// Joule de mentira, para probar la app sin el aparato (abrir con ?demo).
// Imita navigator.bluetooth y responde los mismos mensajes que el real.

import { CAMPO, PASO, leerCampos, sobre, aHex, unir, campoEntero as entero, campoBytes as bloque, campoDecimal as decimal } from './protocolo.js'
import { SERVICIO, ESCRIBIR, LEER, AVISOS } from './joule.js'

const AMBIENTE = 26

export class JouleSimulado {
  constructor({ gradosPorSegundo = 1.5, botonSolo = 2500 } = {}) {
    this.gradosPorSegundo = gradosPorSegundo
    this.botonSolo = botonSolo // ms hasta "apretar" el botón; null = a mano
    this.temperatura = AMBIENTE
    this.objetivo = null
    this.paso = PASO.INACTIVO
    this.error = 0
    this.secuencia = 1
    this.clave = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
    this.autorizado = false
    this.rechazos = [] // códigos que devolverán los próximos inicios
    this.recibidos = []
    this.buzon = new Uint8Array(0)
    this.reloj = Date.now()
    this._armar()
  }

  _armar() {
    const sim = this
    const avisos = new EventTarget()
    avisos.startNotifications = async () => avisos
    this.avisos = avisos
    const partes = {
      [ESCRIBIR]: { writeValueWithResponse: async (b) => { sim._exigirConexion(); sim._atender(new Uint8Array(b)) } },
      [LEER]: { readValue: async () => { sim._exigirConexion(); return new DataView(sim.buzon.slice().buffer) } },
      [AVISOS]: avisos,
    }
    const servicio = { getCharacteristic: async (u) => partes[u] }
    this.aparato = new EventTarget()
    this.aparato.id = 'demo'
    this.aparato.name = 'Joule de prueba'
    this.aparato.gatt = {
      connected: false,
      connect: async () => { sim.aparato.gatt.connected = true; sim.autorizado = false; return sim.aparato.gatt },
      disconnect: () => sim.cortar(),
      getPrimaryService: async (u) => { if (u !== SERVICIO) throw new Error('Servicio desconocido'); return servicio },
    }
    this.bluetooth = { requestDevice: async () => sim.aparato }
  }

  _exigirConexion() { if (!this.aparato.gatt.connected) throw new Error('GATT desconectado') }

  cortar() {
    if (!this.aparato.gatt.connected) return
    this.aparato.gatt.connected = false
    this.aparato.dispatchEvent(new Event('gattserverdisconnected'))
  }

  apretarBoton() {
    if (this.esperandoBoton) {
      this.esperandoBoton = false
      this._responder(CAMPO.claveRespuesta, unir(bloque(1, this.clave), entero(2, 0)))
    } else {
      this.paso = PASO.INACTIVO // igual que el real: el botón apaga
      this.objetivo = null
    }
  }

  _avanzar() {
    const ahora = Date.now()
    const cambio = ((ahora - this.reloj) / 1000) * this.gradosPorSegundo
    this.reloj = ahora
    if (this.objetivo === null) {
      this.temperatura = Math.max(AMBIENTE, this.temperatura - cambio / 20)
    } else {
      const falta = this.objetivo - this.temperatura
      this.temperatura += Math.sign(falta) * Math.min(Math.abs(falta), cambio)
      this.paso = Math.abs(this.objetivo - this.temperatura) < 0.1 ? PASO.COCINANDO : PASO.CALENTANDO
    }
  }

  _responder(campo, cuerpo = new Uint8Array(0)) {
    // El real avisa con 4 bytes y deja el mensaje en la característica de lectura.
    this.buzon = sobre(campo, cuerpo)
    const aviso = new Event('characteristicvaluechanged')
    this.avisos.value = new DataView(new Uint8Array(4).buffer)
    setTimeout(() => { if (this.aparato.gatt.connected) this.avisos.dispatchEvent(aviso) }, 2)
  }

  _atender(bytes) {
    this._avanzar()
    const campos = leerCampos(bytes)
    const campo = [...campos.keys()].find((c) => c > 6)
    const cuerpo = leerCampos(campos.get(campo))
    this.recibidos.push(campo)
    switch (campo) {
      case CAMPO.clavePedido:
        this.esperandoBoton = true
        if (this.botonSolo !== null) setTimeout(() => this.esperandoBoton && this.apretarBoton(), this.botonSolo)
        break
      case CAMPO.enviarClavePedido:
        this.autorizado = aHex(cuerpo.get(1)) === aHex(this.clave)
        this._responder(CAMPO.enviarClaveRespuesta, entero(1, this.autorizado ? 0 : 15))
        break
      case CAMPO.pedirDatos:
        this.secuencia++
        this._responder(CAMPO.datos, unir(
          entero(1, 7), entero(2, this.secuencia), entero(4, this.error),
          decimal(10, this.temperatura), entero(11, this.paso),
        ))
        break
      case CAMPO.describirPedido:
        this._responder(CAMPO.describirRespuesta, unir(entero(1, 7), bloque(2, decimal(1, this.objetivo ?? 0))))
        break
      case CAMPO.identificarPedido:
        this._responder(CAMPO.identificarRespuesta)
        break
      case CAMPO.limpiarErrorPedido:
        this.error = 0
        this._responder(CAMPO.limpiarErrorRespuesta, entero(1, 0))
        break
      case CAMPO.iniciarPedido: {
        let codigo = this.rechazos.shift() ?? 0
        if (!this.autorizado) codigo = 15
        else if (this.objetivo !== null || cuerpo.get(3) !== this.secuencia) codigo = 8
        if (codigo === 0) {
          const t = leerCampos(cuerpo.get(1)).get(1)
          this.objetivo = new DataView(t.buffer, t.byteOffset, 4).getFloat32(0, true)
          this.paso = PASO.CALENTANDO
        }
        this._responder(CAMPO.iniciarRespuesta, entero(1, codigo))
        break
      }
      case CAMPO.detenerPedido:
        this._responder(CAMPO.detenerRespuesta, entero(1, this.objetivo === null ? 8 : 0))
        this.objetivo = null
        this.paso = PASO.INACTIVO
        break
    }
  }
}
