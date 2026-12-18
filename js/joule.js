// Conexión Bluetooth directa con el Joule (API Web Bluetooth).

import {
  CAMPO, PASO, RESULTADO, estaActivo, leerMensaje, aHex, deHex, nuevoCookId,
  msgPedirClave, msgEnviarClave, msgPedirDatos, msgDescribir, msgIdentificar,
  msgDetener, msgLimpiarError, msgIniciar,
} from './protocolo.js'

export const SERVICIO = '700b4321-9836-4383-a2b2-31a9098d1473'
export const ESCRIBIR = '700b4322-9836-4383-a2b2-31a9098d1473'
export const LEER = '700b4323-9836-4383-a2b2-31a9098d1473'
export const AVISOS = '700b4325-9836-4383-a2b2-31a9098d1473'

const LLAVE_GUARDADA = 'joule.clave'
const ESPERA_RESPUESTA = 10000
const ESPERA_BOTON = 60000

const NOMBRES = Object.fromEntries(Object.entries(CAMPO).map(([nombre, n]) => [n, nombre]))

export const dormir = (ms) => new Promise((listo) => setTimeout(listo, ms))

function conLimite(promesa, ms, mensaje) {
  let reloj
  const limite = new Promise((_, fallar) => { reloj = setTimeout(() => fallar(new Error(mensaje)), ms) })
  return Promise.race([promesa, limite]).finally(() => clearTimeout(reloj))
}

export class Joule extends EventTarget {
  // `pausa` acorta las esperas en las pruebas.
  constructor({ bluetooth = globalThis.navigator?.bluetooth, memoria = globalThis.localStorage, pausa = 500 } = {}) {
    super()
    this.bluetooth = bluetooth
    this.memoria = memoria
    this.pausa = pausa
    this.aparato = null
    this.listo = false
    this.objetivo = null
    this.ultimo = null
    this.espera = null
    this.lecturas = Promise.resolve()
    this.ordenes = Promise.resolve()
    this.ocupado = false
    this.yaVisto = null
    this._alAvisar = (e) => this._recibirAviso(e.target.value)
    this._alDesconectar = () => this._desconectado()
  }

  get conectado() { return this.listo && !!this.aparato?.gatt?.connected }
  get activo() { return estaActivo(this.ultimo?.paso) }

  _emitir(tipo, detalle) { this.dispatchEvent(Object.assign(new Event(tipo), { detalle })) }
  _anotar(texto) { this._emitir('registro', texto) }

  // --- Conectar ------------------------------------------------------------

  async elegir() {
    const aparato = await this.bluetooth.requestDevice({
      filters: [{ services: [SERVICIO] }, { namePrefix: 'Joule' }],
      optionalServices: [SERVICIO],
    })
    this.aparato?.removeEventListener('gattserverdisconnected', this._alDesconectar)
    this.aparato = aparato
    aparato.addEventListener('gattserverdisconnected', this._alDesconectar)
  }

  async conectar() {
    if (!this.aparato) await this.elegir()
    try {
      await this._abrir()
    } catch (error) {
      this._anotar(`falló la conexión: ${error.message}`)
      this.desconectar()
      throw error
    }
  }

  async _abrir() {
    this._emitir('estado', 'conectando')
    const gatt = await conLimite(this.aparato.gatt.connect(), 20000, 'El Joule no contestó. Acercate y revisá que esté enchufado.')
    const servicio = await gatt.getPrimaryService(SERVICIO)
    this.cEscribir = await servicio.getCharacteristic(ESCRIBIR)
    this.cLeer = await servicio.getCharacteristic(LEER)
    this.cAvisos?.removeEventListener('characteristicvaluechanged', this._alAvisar)
    this.cAvisos = await servicio.getCharacteristic(AVISOS)
    this.cAvisos.addEventListener('characteristicvaluechanged', this._alAvisar)
    this.ultimo = null
    this.objetivo = null
    await this.cAvisos.startNotifications()
    await dormir(this.pausa) // el radio del Joule necesita un momento después de suscribirse
    await this._leer()

    await this._autorizar()
    await this._refrescar()
    if (this.activo) await this._averiguarObjetivo()
    this.listo = true
    this._emitir('estado', 'conectado')
    this._emitir('datos', this.ultimo)
  }

  async _autorizar() {
    const guardada = this.memoria.getItem(LLAVE_GUARDADA)
    if (guardada) {
      const r = await this._pedir(msgEnviarClave(deHex(guardada)), CAMPO.enviarClaveRespuesta)
      if (r.resultado === RESULTADO.OK) return
      this._anotar('la clave guardada ya no sirve; hay que emparejar otra vez')
      this.memoria.removeItem(LLAVE_GUARDADA)
    }
    this._emitir('estado', 'boton')
    const r = await this._pedir(msgPedirClave(), CAMPO.claveRespuesta, ESPERA_BOTON,
      'No se detectó el botón del Joule a tiempo. Intentá de nuevo.')
    if (r.resultado !== RESULTADO.OK || !r.clave?.length) throw new Error(`El Joule rechazó el emparejamiento (código ${r.resultado}).`)
    this._emitir('estado', 'conectando')
    const ok = await this._pedir(msgEnviarClave(r.clave), CAMPO.enviarClaveRespuesta)
    if (ok.resultado !== RESULTADO.OK) throw new Error(`El Joule no aceptó la clave nueva (código ${ok.resultado}).`)
    this.memoria.setItem(LLAVE_GUARDADA, aHex(r.clave))
  }

  // Si ya estaba cocinando al conectarse, recupera a qué temperatura.
  async _averiguarObjetivo() {
    try {
      const r = await this._pedir(msgDescribir(this.ultimo.feedId), CAMPO.describirRespuesta, 5000)
      if (r.temperatura > 0) this.objetivo = r.temperatura
    } catch (error) {
      this._anotar(`no se pudo leer el objetivo: ${error.message}`)
    }
  }

  desconectar() {
    const gatt = this.aparato?.gatt
    if (gatt?.connected) gatt.disconnect()
    this._desconectado()
  }

  _desconectado() {
    const estaba = this.listo
    this.listo = false
    this.espera?.fallar(new Error('Se perdió la conexión con el Joule.'))
    if (estaba) this._emitir('estado', 'desconectado')
  }

  olvidar() {
    this.memoria.removeItem(LLAVE_GUARDADA)
    this.desconectar()
    this.aparato = null
  }

  // --- Órdenes -------------------------------------------------------------

  // Las órdenes van de una en una; el Joule no distingue respuestas simultáneas.
  _enTurno(tarea) {
    const turno = this.ordenes.then(async () => {
      if (!this.conectado) throw new Error('El Joule no está conectado.')
      this.ocupado = true
      try { return await tarea() } finally { this.ocupado = false }
    })
    this.ordenes = turno.catch(() => {})
    return turno
  }

  actualizar() {
    if (this.ocupado || !this.conectado) return Promise.resolve()
    return this._enTurno(() => this._escribir(msgPedirDatos()))
  }

  // Sirve también para cambiar la temperatura a medio camino: el Joule no
  // acepta otro programa encima, así que se detiene y arranca de nuevo.
  iniciar(temperatura) {
    return this._enTurno(async () => {
      msgIniciar({ temperatura }) // valida el rango antes de apagar nada
      await this._refrescar()
      if (this.ultimo?.error) await this._pedir(msgLimpiarError(), CAMPO.limpiarErrorRespuesta).catch(() => {})
      if (this.activo) {
        await this._detener()
        await dormir(this.pausa)
      }
      await this._iniciar(temperatura)
      this.objetivo = temperatura
      this._emitir('datos', this.ultimo)
    })
  }

  async _iniciar(temperatura) {
    let codigo = null
    for (let intento = 1; intento <= 3; intento++) {
      for (const completo of [false, true]) {
        await this._refrescar()
        // Una respuesta perdida no significa rechazo: si ya calienta, arrancó.
        if (codigo === 'sin respuesta' && this.activo) return
        await this._pedir(msgIdentificar(), CAMPO.identificarRespuesta, 2500).catch(() => {})
        const pedido = msgIniciar({ temperatura, ultimo: this.ultimo, cookId: completo ? nuevoCookId() : null })
        try {
          codigo = (await this._pedir(pedido, CAMPO.iniciarRespuesta)).resultado
        } catch (error) {
          if (!this.aparato.gatt.connected) throw error
          codigo = 'sin respuesta'
        }
        if (codigo === RESULTADO.OK) {
          await this._refrescar()
          return
        }
        this._anotar(`inicio ${completo ? 'completo' : 'corto'}, intento ${intento}: ${codigo}`)
      }
      await dormir(this.pausa)
    }
    await this._refrescar()
    if (codigo === 'sin respuesta' && this.activo) return
    throw new Error(`El Joule no aceptó la orden (${codigo}). Revisá que esté dentro del agua.`)
  }

  detener() {
    return this._enTurno(async () => {
      await this._detener()
      this._emitir('datos', this.ultimo)
    })
  }

  async _detener() {
    const { resultado } = await this._pedir(msgDetener(), CAMPO.detenerRespuesta)
    if (resultado !== RESULTADO.OK && resultado !== RESULTADO.ESTADO_INVALIDO) {
      throw new Error(`El Joule no aceptó apagarse (código ${resultado}). Apagalo con el botón de arriba.`)
    }
    // Se confirma con datos frescos; un paquete atrasado puede decir que sigue activo.
    for (let i = 0; i < 4; i++) {
      const hayDato = await this._refrescar()
      if (!hayDato && this.ultimo) this.ultimo = { ...this.ultimo, paso: PASO.INACTIVO } // dijo que sí y dejó de transmitir
      if (!this.activo) { this.objetivo = null; return }
      await dormir(this.pausa)
    }
    throw new Error('El Joule sigue calentando. Apagalo con el botón de arriba.')
  }

  // --- Mensajes ------------------------------------------------------------

  // Pide un dato nuevo y dice si llegó. Apagado, el Joule podría no mandar nada.
  async _refrescar() {
    const anterior = this.ultimo
    await this._escribir(msgPedirDatos())
    const limite = Date.now() + 3000
    while (this.ultimo === anterior && Date.now() < limite) await dormir(25)
    if (this.ultimo === anterior) await this._leer()
    return this.ultimo !== anterior
  }

  async _pedir(mensaje, tipo, ms = ESPERA_RESPUESTA, alVencer = 'El Joule no respondió a tiempo.') {
    await this.lecturas // que no quede una respuesta vieja por leer
    let espera
    const respuesta = new Promise((cumplir, fallar) => { espera = { tipo, cumplir, fallar } })
    respuesta.catch(() => {})
    this.espera = espera
    try {
      await this._escribir(mensaje)
      return await conLimite(respuesta, ms, alVencer)
    } finally {
      if (this.espera === espera) this.espera = null
    }
  }

  async _escribir(bytes) {
    const c = this.cEscribir
    const envio = c.writeValueWithResponse ? c.writeValueWithResponse(bytes) : c.writeValue(bytes)
    await conLimite(envio, ESPERA_RESPUESTA, 'El Joule no recibió la orden.')
  }

  // El aviso a veces trae el mensaje y a veces solo indica que hay algo para leer.
  _recibirAviso(valor) {
    const bytes = aBytes(valor)
    if (bytes.length && this._procesar(bytes)) this.yaVisto = aHex(bytes)
    this._leer()
  }

  _leer() {
    this.lecturas = this.lecturas.then(async () => {
      if (!this.aparato?.gatt?.connected) return
      const bytes = aBytes(await conLimite(this.cLeer.readValue(), 5000, 'lectura sin respuesta'))
      const repetido = aHex(bytes) === this.yaVisto
      this.yaVisto = null
      if (bytes.length && !repetido) this._procesar(bytes)
    }).catch((error) => this._anotar(`lectura: ${error.message}`))
    return this.lecturas
  }

  _procesar(bytes) {
    let mensaje
    try { mensaje = leerMensaje(bytes) } catch { return false }
    if (!mensaje) return false
    if (mensaje.datos) {
      if (mensaje.datos.temperatura === undefined) return true
      this.ultimo = mensaje.datos
      if (this.listo && !this.ocupado) this._emitir('datos', this.ultimo)
    } else {
      // Nunca se anota la clave, solo el nombre y el resultado.
      this._anotar(`${NOMBRES[mensaje.tipo]} ${mensaje.resultado ?? ''}`.trim())
    }
    if (this.espera?.tipo === mensaje.tipo) {
      const { cumplir } = this.espera
      this.espera = null
      cumplir(mensaje)
    }
    return true
  }
}

const aBytes = (v) => (v ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(0))
