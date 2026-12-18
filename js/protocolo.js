// Mensajes que entiende el Joule original (ChefSteps, 2016).
//
// Cada paquete es un `StreamMessage` de protobuf. Los números de campo vienen
// de joule.proto, publicado en https://github.com/arcsur/joule-ble (Apache 2.0).
// Solo se codifican los pocos campos que hacen falta, así no se necesita
// ninguna librería.

export const CAMPO = {
  iniciarPedido: 50,
  iniciarRespuesta: 51,
  detenerPedido: 60,
  detenerRespuesta: 61,
  pedirDatos: 70,
  datos: 90,
  describirPedido: 95,
  describirRespuesta: 96,
  limpiarErrorPedido: 104,
  limpiarErrorRespuesta: 105,
  clavePedido: 120,
  claveRespuesta: 121,
  enviarClavePedido: 130,
  enviarClaveRespuesta: 131,
  identificarPedido: 152,
  identificarRespuesta: 153,
}

export const PASO = { INACTIVO: 0, CALENTANDO: 1, ESPERANDO_COMIDA: 2, COCINANDO: 3, RETIRAR_COMIDA: 4, ERROR: 5 }
const PASOS_ACTIVOS = [PASO.CALENTANDO, PASO.ESPERANDO_COMIDA, PASO.COCINANDO, PASO.RETIRAR_COMIDA]
export const estaActivo = (paso) => PASOS_ACTIVOS.includes(paso)

export const RESULTADO = { OK: 0, ESTADO_INVALIDO: 8 }

export const TEMP_MIN = 20
export const TEMP_MAX = 90 // el mismo tope de la app oficial

const VACIO = new Uint8Array(0)

// --- Codificar -------------------------------------------------------------

export function unir(...partes) {
  const salida = new Uint8Array(partes.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of partes) { salida.set(p, i); i += p.length }
  return salida
}

function varint(n) {
  const bytes = []
  while (n > 127) { bytes.push((n % 128) | 128); n = Math.floor(n / 128) }
  bytes.push(n)
  return Uint8Array.from(bytes)
}

const etiqueta = (campo, tipo) => varint(campo * 8 + tipo)
export const campoEntero = (campo, n) => unir(etiqueta(campo, 0), varint(n))
export const campoBytes = (campo, b) => unir(etiqueta(campo, 2), varint(b.length), b)

function campo32(campo, escribir) {
  const b = new Uint8Array(4)
  escribir(new DataView(b.buffer))
  return unir(etiqueta(campo, 5), b)
}

export const campoDecimal = (campo, n) => campo32(campo, (v) => v.setFloat32(0, n, true))
const campoFijo32 = (campo, n) => campo32(campo, (v) => v.setUint32(0, n, true))

const numeroAlAzar = () => Math.floor(Math.random() * (2 ** 31 - 1)) + 1

// Remitente y destinatario van vacíos, igual que en la app oficial de iPhone.
export function sobre(campo, cuerpo = VACIO, numero = numeroAlAzar()) {
  return unir(campoFijo32(1, numero), campoBytes(5, VACIO), campoBytes(6, VACIO), campoBytes(campo, cuerpo))
}

export const msgPedirClave = (n) => sobre(CAMPO.clavePedido, VACIO, n)
export const msgEnviarClave = (clave, n) => sobre(CAMPO.enviarClavePedido, campoBytes(1, clave), n)
export const msgPedirDatos = (n) => sobre(CAMPO.pedirDatos, campoEntero(1, 1), n)
export const msgDescribir = (feedId, n) => sobre(CAMPO.describirPedido, campoEntero(1, feedId), n)
export const msgIdentificar = (n) => sobre(CAMPO.identificarPedido, VACIO, n)
export const msgDetener = (n) => sobre(CAMPO.detenerPedido, VACIO, n)
export const msgLimpiarError = (n) => sobre(CAMPO.limpiarErrorPedido, VACIO, n)

// Según el firmware, el Joule acepta el pedido corto o el completo (con cookId).
// feedId y secuencia repiten los del último dato recibido; si son viejos, lo rechaza.
export function msgIniciar({ temperatura, ultimo, cookId = null }, n) {
  if (!(temperatura >= TEMP_MIN && temperatura <= TEMP_MAX)) {
    throw new RangeError(`La temperatura tiene que estar entre ${TEMP_MIN} y ${TEMP_MAX} °C.`)
  }
  const programa = [campoDecimal(1, temperatura), campoEntero(5, 0)]
  if (cookId) {
    programa.push(campoBytes(6, campoBytes(4, new TextEncoder().encode(cookId))), campoEntero(7, 0))
  }
  const cuerpo = [campoBytes(1, unir(...programa))]
  if (ultimo?.feedId) cuerpo.push(campoEntero(2, ultimo.feedId))
  if (ultimo?.secuencia) cuerpo.push(campoEntero(3, ultimo.secuencia))
  return sobre(CAMPO.iniciarPedido, unir(...cuerpo), n)
}

export const nuevoCookId = () =>
  Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')

// --- Decodificar -----------------------------------------------------------

function leerVarint(b, i) {
  let valor = 0
  for (let pos = 0; pos < 10; pos++) {
    if (i >= b.length) throw new Error('Mensaje incompleto')
    const byte = b[i++]
    valor += (byte & 127) * 2 ** (7 * pos)
    if (byte < 128) return [valor, i]
  }
  throw new Error('Número inválido')
}

export function leerCampos(b) {
  const campos = new Map()
  let i = 0
  const tomar = (n) => {
    if (i + n > b.length) throw new Error('Mensaje incompleto')
    const trozo = b.slice(i, i + n)
    i += n
    return trozo
  }
  while (i < b.length) {
    let marca, valor
    ;[marca, i] = leerVarint(b, i)
    const campo = Math.floor(marca / 8)
    const tipo = marca % 8
    if (campo === 0) throw new Error('Campo inválido')
    if (tipo === 0) [valor, i] = leerVarint(b, i)
    else if (tipo === 1) valor = tomar(8)
    else if (tipo === 2) {
      let largo
      ;[largo, i] = leerVarint(b, i)
      valor = tomar(largo)
    } else if (tipo === 5) valor = tomar(4)
    else throw new Error('Tipo desconocido')
    campos.set(campo, valor)
  }
  return campos
}

const esBytes = (v) => v instanceof Uint8Array
const entero = (v) => (typeof v === 'number' ? v : 0)
const decimal = (v) => (esBytes(v) && v.length === 4 ? new DataView(v.buffer, v.byteOffset, 4).getFloat32(0, true) : undefined)

// Devuelve { tipo, ... } o null si es un mensaje que no nos interesa.
export function leerMensaje(bytes) {
  for (const [campo, cuerpo] of leerCampos(bytes)) {
    if (!esBytes(cuerpo)) continue
    switch (campo) {
      case CAMPO.datos: {
        const d = leerCampos(cuerpo)
        return {
          tipo: campo,
          datos: {
            feedId: entero(d.get(1)),
            secuencia: entero(d.get(2)),
            error: entero(d.get(4)),
            temperatura: decimal(d.get(10)),
            paso: entero(d.get(11)),
          },
        }
      }
      case CAMPO.claveRespuesta: {
        const d = leerCampos(cuerpo)
        return { tipo: campo, clave: d.get(1), resultado: entero(d.get(2)) }
      }
      case CAMPO.describirRespuesta: {
        const d = leerCampos(cuerpo)
        const programa = esBytes(d.get(2)) ? leerCampos(d.get(2)) : new Map()
        return { tipo: campo, resultado: entero(d.get(3)), temperatura: decimal(programa.get(1)) }
      }
      case CAMPO.iniciarRespuesta:
      case CAMPO.detenerRespuesta:
      case CAMPO.limpiarErrorRespuesta:
      case CAMPO.enviarClaveRespuesta:
        return { tipo: campo, resultado: entero(leerCampos(cuerpo).get(1)) }
      case CAMPO.identificarRespuesta:
        return { tipo: campo }
    }
  }
  return null
}

export const aHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export const deHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16))
