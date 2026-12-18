import test from 'node:test'
import assert from 'node:assert/strict'
import { Joule, dormir } from '../js/joule.js'
import { JouleSimulado } from '../js/simulador.js'
import * as P from '../js/protocolo.js'
import * as R from '../js/reloj.js'

function memoriaFalsa() {
  const m = new Map()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }
}

async function preparar(opciones = {}) {
  const sim = new JouleSimulado({ gradosPorSegundo: 400, botonSolo: 5, ...opciones })
  const memoria = memoriaFalsa()
  const joule = new Joule({ bluetooth: sim.bluetooth, memoria, pausa: 5 })
  const estados = []
  const registro = []
  joule.addEventListener('estado', (e) => estados.push(e.detalle))
  joule.addEventListener('registro', (e) => registro.push(e.detalle))
  return { sim, memoria, joule, estados, registro }
}

test('el mensaje de inicio tiene los bytes esperados', () => {
  const b = P.msgIniciar({ temperatura: 43, ultimo: { feedId: 7, secuencia: 300 } }, 1)
  // handle=1, direcciones vacías, campo 50 { programa {43.0, manual}, feed 7, secuencia 300 }
  assert.equal(P.aHex(b), '0d01000000' + '2a00' + '3200' + '92030e' + '0a07' + '0d00002c42' + '2800' + '1007' + '18ac02')
})

test('no deja pedir temperaturas fuera de rango', () => {
  for (const t of [19, 91, NaN, undefined]) assert.throws(() => P.msgIniciar({ temperatura: t }), RangeError)
})

test('un aviso de 4 bytes no se confunde con un mensaje', () => {
  for (const b of [[0, 0, 0, 0], [1, 0, 0, 0], [5, 0, 0, 0]]) assert.throws(() => P.leerMensaje(Uint8Array.from(b)))
})

test('empareja con el botón la primera vez y con la clave guardada después', async () => {
  const { sim, joule, estados, memoria } = await preparar()
  await joule.conectar()
  assert.ok(estados.includes('boton'))
  assert.equal(memoria.getItem('joule.clave'), P.aHex(sim.clave))
  joule.desconectar()
  estados.length = 0
  await joule.conectar()
  assert.ok(!estados.includes('boton'))
  assert.ok(joule.conectado)
})

test('si la clave guardada ya no sirve, vuelve a emparejar', async () => {
  const { joule, memoria, sim } = await preparar()
  memoria.setItem('joule.clave', 'ffff')
  await joule.conectar()
  assert.equal(memoria.getItem('joule.clave'), P.aHex(sim.clave))
})

test('la clave nunca aparece en el registro', async () => {
  const { joule, sim, registro } = await preparar()
  await joule.conectar()
  assert.ok(registro.length > 0)
  assert.ok(!registro.join(' ').includes(P.aHex(sim.clave)))
})

test('calienta, llega a la temperatura y se apaga', async () => {
  const { joule, sim } = await preparar()
  await joule.conectar()
  await joule.iniciar(43)
  assert.equal(sim.objetivo, 43)
  assert.ok(joule.activo)
  await dormir(80)
  await joule.actualizar()
  await dormir(20)
  assert.equal(joule.ultimo.paso, P.PASO.COCINANDO)
  assert.equal(joule.ultimo.temperatura, 43)
  await joule.detener()
  assert.equal(sim.objetivo, null)
  assert.ok(!joule.activo)
})

test('cambiar la temperatura apaga y vuelve a encender', async () => {
  const { joule, sim } = await preparar()
  await joule.conectar()
  await joule.iniciar(43)
  await joule.iniciar(56.5)
  assert.equal(sim.objetivo, 56.5)
  assert.equal(joule.objetivo, 56.5)
})

test('una temperatura inválida no apaga la cocción en curso', async () => {
  const { joule, sim } = await preparar()
  await joule.conectar()
  await joule.iniciar(43)
  await assert.rejects(joule.iniciar(95), RangeError)
  assert.equal(sim.objetivo, 43)
})

test('reintenta si el Joule rechaza el primer inicio', async () => {
  const { joule, sim } = await preparar()
  await joule.conectar()
  sim.rechazos = [8, 8, 3]
  await joule.iniciar(60)
  assert.equal(sim.objetivo, 60)
})

test('avisa si el Joule rechaza siempre', async () => {
  const { joule, sim } = await preparar()
  await joule.conectar()
  sim.rechazos = Array(6).fill(3)
  await assert.rejects(joule.iniciar(60), /no aceptó/)
  assert.ok(!joule.activo)
})

test('al reconectarse recupera la cocción en curso', async () => {
  const { joule, sim, estados } = await preparar()
  await joule.conectar()
  await joule.iniciar(43)
  sim.cortar()
  assert.equal(estados.at(-1), 'desconectado')
  assert.equal(sim.objetivo, 43, 'el Joule sigue solo')
  await joule.conectar()
  assert.equal(joule.objetivo, 43)
  assert.ok(joule.activo)
})

test('un corte a media orden falla enseguida, sin quedarse pegado', async () => {
  const { joule, sim } = await preparar({ botonSolo: null })
  const conexion = joule.conectar()
  await dormir(60)
  sim.cortar()
  // Antes de terminar de conectar, el corte también tiene que liberar la espera.
  await assert.rejects(conexion)
})

test('se puede conectar aunque apagado no mande temperatura', async () => {
  const { joule, sim } = await preparar()
  const atender = sim._atender.bind(sim)
  sim._atender = (b) => { if (!P.leerCampos(b).has(P.CAMPO.pedirDatos)) atender(b) }
  await joule.conectar()
  assert.ok(joule.conectado)
  assert.equal(joule.ultimo, null)
})

test('el reloj cuenta por hora de fin y aguanta tiempo extra', () => {
  let r = R.crearReloj(60000)
  assert.equal(R.vencido(r, 1e12), false)
  r = R.empezar(r, 1000)
  assert.equal(R.restante(r, 31000), 30000)
  assert.equal(R.vencido(r, 61000), true)
  r = R.sumar(r, 15000, 100000)
  assert.equal(R.restante(r, 100000), 15000)
  assert.equal(R.formatoDuracion(8 * 3600000, false), '8 h')
  assert.equal(R.formatoDuracion(90 * 60000, false), '1 h 30 min')
  assert.equal(R.formatoDuracion(0, false), '0 min')
  assert.equal(R.formatoDuracion(3723000), '1:02:03')
})

// Bytes calculados a mano desde joule.proto: marca = campo*8 + tipo, en varint.
// 60→e203 70→b204 95→fa05 104→c206 120→c207 130→9208 152→c209
test('los demás mensajes tienen los bytes esperados', () => {
  const inicio = '0d01000000' + '2a00' + '3200'
  const clave = Uint8Array.from([0xaa, 0xbb, 0xcc])
  assert.equal(P.aHex(P.msgDetener(1)), inicio + 'e20300')
  assert.equal(P.aHex(P.msgPedirDatos(1)), inicio + 'b204020801')
  assert.equal(P.aHex(P.msgDescribir(300, 1)), inicio + 'fa050308ac02')
  assert.equal(P.aHex(P.msgLimpiarError(1)), inicio + 'c20600')
  assert.equal(P.aHex(P.msgPedirClave(1)), inicio + 'c20700')
  assert.equal(P.aHex(P.msgEnviarClave(clave, 1)), inicio + '9208050a03aabbcc')
  assert.equal(P.aHex(P.msgIdentificar(1)), inicio + 'c20900')
})

test('entiende respuestas armadas a mano', () => {
  // datos(90) {feedId 7, secuencia 300, error 0, 43.0 °C, paso 3, campo extra 54}
  const d = P.leerMensaje(P.deHex('0d01000000' + 'd205' + '12' + '0807' + '10ac02' + '2000' + '550' + '0002c42' + '5803' + 'b003e807'))
  assert.deepEqual(d.datos, { feedId: 7, secuencia: 300, error: 0, temperatura: 43, paso: 3 })
  // claveRespuesta(121) {clave aabb, resultado 0}; iniciarRespuesta(51) {8}
  assert.deepEqual(P.leerMensaje(P.deHex('ca0706' + '0a02aabb' + '1000')), { tipo: 121, clave: Uint8Array.from([0xaa, 0xbb]), resultado: 0 })
  assert.deepEqual(P.leerMensaje(P.deHex('9a03020808')), { tipo: 51, resultado: 8 })
  // Protobuf omite los ceros: respuesta vacía significa éxito.
  assert.deepEqual(P.leerMensaje(P.deHex('9a0300')), { tipo: 51, resultado: 0 })
})
