import { Joule, dormir } from './joule.js'
import { PASO, TEMP_MIN, TEMP_MAX, estaActivo } from './protocolo.js'
import { crearReloj, empezar, sumar, restante, vencido, formatoDuracion } from './reloj.js'

const RECETAS = [
  { nombre: 'Yogur', temp: 43, min: 480 },
  { nombre: 'Res término medio', temp: 56, min: 120 },
  { nombre: 'Pollo', temp: 63, min: 90 },
  { nombre: 'Cerdo', temp: 60, min: 120 },
  { nombre: 'Huevo suave', temp: 63, min: 60 },
  { nombre: 'Vegetales', temp: 85, min: 60 },
]
const CERCA = 0.5 // °C de diferencia para dar el agua por lista
const CADA = 5000 // ms entre pedidos de temperatura

const $ = (id) => document.getElementById(id)
const parametros = new URLSearchParams(location.search)
const demo = parametros.has('demo')
const PREFIJO = demo ? 'demo.' : ''

const memoria = {
  getItem: (k) => { try { return localStorage.getItem(PREFIJO + k) } catch { return null } },
  setItem: (k, v) => { try { localStorage.setItem(PREFIJO + k, v) } catch {} },
  removeItem: (k) => { try { localStorage.removeItem(PREFIJO + k) } catch {} },
}
const leerJson = (k) => { try { return JSON.parse(memoria.getItem(k)) } catch { return null } }

let bluetooth = navigator.bluetooth
if (demo) {
  const { JouleSimulado } = await import('./simulador.js')
  window.simulador = new JouleSimulado()
  bluetooth = window.simulador.bluetooth
}

const joule = new Joule({ bluetooth, memoria })

const ui = {
  estado: 'desconectado', // conectando | boton | conectado | reconectando
  ocupado: '',
  error: '',
  aviso: '',
  cambiando: false,
  confirmarApagar: false,
  inicioTemp: null,
  ...({ temp: 43, min: 480, ...leerJson('joule.eleccion') }),
}
let reloj = leerJson('joule.reloj')
const registro = []

// --- Conexión --------------------------------------------------------------

joule.addEventListener('estado', ({ detalle }) => {
  if (detalle === 'desconectado') return void alPerderConexion()
  if (ui.estado === 'reconectando' && detalle === 'conectando') return
  ui.estado = detalle
  pintar()
})
joule.addEventListener('registro', ({ detalle }) => {
  registro.push(`${new Date().toLocaleTimeString('es-CR')}  ${detalle}`)
  if (registro.length > 200) registro.shift()
  $('registro').textContent = registro.join('\n')
})
joule.addEventListener('datos', alRecibirDatos)

async function conectar() {
  prepararSonido()
  ui.error = ''
  ui.aviso = ''
  try {
    await joule.conectar()
    alConectar()
  } catch (error) {
    ui.estado = 'desconectado'
    // Cerrar la lista de aparatos sin elegir no es un error.
    if (error.name !== 'NotFoundError' && error.name !== 'AbortError') ui.error = error.message
  }
  pintar()
}

function alConectar() {
  if (joule.ultimo && !joule.activo && reloj) {
    guardarReloj(null)
    ui.aviso = 'El Joule ya estaba apagado cuando se conectó.'
  }
  mantenerPantalla()
}

let aPropio = false // la desconexión la pidió la persona
async function alPerderConexion() {
  if (aPropio) { aPropio = false; ui.estado = 'desconectado'; return pintar() }
  if (ui.estado === 'reconectando') return
  ui.estado = 'reconectando'
  pintar()
  for (let i = 0; i < 6 && ui.estado === 'reconectando'; i++) {
    await dormir(Math.min(1000 * 2 ** i, 15000))
    if (ui.estado !== 'reconectando') return
    try {
      await joule.conectar()
      alConectar()
      return pintar()
    } catch { if (ui.estado !== 'reconectando') ui.estado = 'reconectando' }
  }
  if (ui.estado !== 'reconectando') return
  ui.estado = 'desconectado'
  ui.error = 'Se perdió la conexión. Si el Joule estaba cocinando, sigue cocinando solo.'
  pintar()
}

// --- Cocción ---------------------------------------------------------------

let estabaActivo = false
function alRecibirDatos({ detalle: d }) {
  if (d) {
    const activo = estaActivo(d.paso)
    if (estabaActivo && !activo && !ui.ocupado) {
      guardarReloj(null)
      ui.inicioTemp = null
      ui.cambiando = false
      ui.aviso = 'El Joule dejó de calentar. Si nadie tocó el botón, revisá el nivel del agua.'
      sonar()
    }
    if (activo && ui.inicioTemp === null) ui.inicioTemp = d.temperatura
    estabaActivo = activo
    if (activo && reloj && !reloj.fin && llegoATemperatura()) guardarReloj(empezar(reloj, Date.now()))
  }
  pintar()
}

function llegoATemperatura() {
  const d = joule.ultimo
  if (!d || !joule.activo || joule.objetivo === null) return false
  return d.temperatura >= joule.objetivo - CERCA
}

async function hacer(texto, tarea) {
  if (ui.ocupado) return
  ui.ocupado = texto
  ui.error = ''
  ui.aviso = ''
  pintar()
  try {
    await tarea()
  } catch (error) {
    ui.error = error.message
  }
  ui.ocupado = ''
  estabaActivo = joule.activo
  pintar()
}

function iniciar() {
  prepararSonido()
  const { temp, min } = ui
  hacer('Encendiendo…', async () => {
    await joule.iniciar(temp)
    ui.inicioTemp = joule.ultimo?.temperatura ?? null
    guardarReloj(min > 0 ? crearReloj(min * 60000) : null)
    if (reloj && llegoATemperatura()) guardarReloj(empezar(reloj, Date.now()))
  })
}

function cambiarTemperatura() {
  const { temp } = ui
  hacer('Cambiando la temperatura…', async () => {
    try {
      await joule.iniciar(temp)
      ui.cambiando = false
      ui.inicioTemp = joule.ultimo?.temperatura ?? null
    } catch (error) {
      if (joule.conectado && !joule.activo) {
        ui.cambiando = false
        throw new Error(`El Joule quedó APAGADO: no aceptó la temperatura nueva. Volvé a iniciarlo. (${error.message})`)
      }
      throw error
    }
  })
}

let relojConfirmar
function apagar() {
  if (!ui.confirmarApagar) {
    ui.confirmarApagar = true
    relojConfirmar = setTimeout(() => { ui.confirmarApagar = false; pintar() }, 4000)
    return pintar()
  }
  clearTimeout(relojConfirmar)
  ui.confirmarApagar = false
  hacer('Apagando…', async () => {
    await joule.detener()
    guardarReloj(null)
    ui.inicioTemp = null
    ui.cambiando = false
  })
}

// --- Reloj de cocción --------------------------------------------------------

function guardarReloj(nuevo) {
  reloj = nuevo
  if (nuevo) memoria.setItem('joule.reloj', JSON.stringify(nuevo))
  else memoria.removeItem('joule.reloj')
}

function cadaSegundo() {
  if (reloj && !reloj.avisado && vencido(reloj, Date.now())) {
    guardarReloj({ ...reloj, avisado: true })
    sonar()
    pintar()
  } else if (reloj?.fin) pintar()
}

// --- Sonido y pantalla encendida ---------------------------------------------

let audio
function prepararSonido() {
  // iPhone solo permite sonido si se activa con un toque.
  const Contexto = window.AudioContext ?? window.webkitAudioContext
  if (!Contexto) return
  audio ??= new Contexto()
  audio.resume?.()
}

function sonar() {
  navigator.vibrate?.([300, 150, 300])
  if (!audio) return
  for (let i = 0; i < 6; i++) {
    const t = audio.currentTime + i * 0.45
    const tono = audio.createOscillator()
    const volumen = audio.createGain()
    tono.frequency.value = i % 2 ? 880 : 660
    volumen.gain.setValueAtTime(0.0001, t)
    volumen.gain.exponentialRampToValueAtTime(0.4, t + 0.02)
    volumen.gain.exponentialRampToValueAtTime(0.0001, t + 0.4)
    tono.connect(volumen).connect(audio.destination)
    tono.start(t)
    tono.stop(t + 0.42)
  }
}

async function mantenerPantalla() {
  try { await navigator.wakeLock?.request('screen') } catch {}
}

// --- Pantalla ----------------------------------------------------------------

const grados = (n) => n.toLocaleString('es-CR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const hora = (ms) => new Date(ms).toLocaleTimeString('es-CR', { hour: 'numeric', minute: '2-digit' })
const mostrar = (id, si) => { $(id).hidden = !si }

function pintar() {
  const d = joule.ultimo
  const enLinea = ui.estado === 'conectado'
  const dentro = enLinea || ui.estado === 'reconectando'
  const activo = dentro && joule.activo
  const eligiendo = dentro && (!activo || ui.cambiando)
  const listo = llegoATemperatura()

  document.body.dataset.vista = !dentro ? 'fuera' : activo ? 'cocinando' : 'quieto'
  $('conexion').textContent = { conectando: 'Conectando…', boton: 'Emparejando…', conectado: demo ? 'Conectado (demo)' : 'Conectado', reconectando: 'Reconectando…', desconectado: 'Sin conexión' }[ui.estado]
  $('conexion').dataset.estado = ui.estado

  mostrar('sin-bluetooth', !bluetooth)
  mostrar('bienvenida', !!bluetooth && ui.estado === 'desconectado')
  mostrar('esperando', ui.estado === 'conectando')
  mostrar('apretar', ui.estado === 'boton')
  mostrar('tanque', dentro)
  mostrar('elegir', eligiendo)
  mostrar('control', activo && !ui.cambiando)

  const falla = dentro && d?.error ? 'El Joule marca una falla. Lo más común es que falte agua: revisá el nivel.' : ''
  $('mensaje').textContent = ui.error || falla || ui.aviso
  $('mensaje').dataset.tipo = ui.error || falla ? 'error' : 'aviso'
  mostrar('mensaje', !!$('mensaje').textContent)

  if (dentro) {
    $('agua-temp').textContent = d ? grados(d.temperatura) : '—'
    $('fase').textContent = !activo ? 'Agua, sin calentar'
      : listo ? 'En temperatura'
      : joule.objetivo !== null && d.temperatura > joule.objetivo + CERCA ? 'Enfriando'
      : 'Calentando'
    $('meta').textContent = activo && joule.objetivo !== null ? `Objetivo ${grados(joule.objetivo)} °C` : ''
    const desde = ui.inicioTemp ?? d?.temperatura ?? 0
    const avance = !activo ? 0.12 : listo || joule.objetivo === null ? 1
      : Math.max(0, Math.min(1, (d.temperatura - desde) / Math.max(1, joule.objetivo - desde)))
    $('agua').style.setProperty('--nivel', String(0.12 + 0.88 * avance))
    pintarReloj(activo)
  }

  if (eligiendo) pintarEleccion(activo)

  $('apagar').textContent = ui.confirmarApagar ? 'Tocá otra vez para apagar' : 'Apagar'
  for (const b of document.querySelectorAll('[data-orden]')) b.disabled = !enLinea || !!ui.ocupado
  $('ocupado').textContent = ui.ocupado
  mostrar('ocupado', !!ui.ocupado)
}

function pintarReloj(activo) {
  const ver = activo && reloj
  mostrar('reloj', !!ver)
  mostrar('empezar-ya', !!ver && !reloj.fin)
  if (!ver) return
  const ahora = Date.now()
  if (!reloj.fin) {
    $('reloj-tiempo').textContent = formatoDuracion(reloj.duracion)
    $('reloj-nota').textContent = joule.objetivo !== null ? `Empieza cuando el agua llegue a ${grados(joule.objetivo)} °C` : 'Empieza cuando el agua esté lista'
  } else if (vencido(reloj, ahora)) {
    $('reloj-tiempo').textContent = '¡Listo!'
    $('reloj-nota').textContent = `Terminó a las ${hora(reloj.fin)} y el Joule sigue encendido`
  } else {
    $('reloj-tiempo').textContent = formatoDuracion(restante(reloj, ahora))
    $('reloj-nota').textContent = `Termina a las ${hora(reloj.fin)}`
  }
}

function pintarEleccion(activo) {
  if (document.activeElement !== $('temp')) $('temp').value = String(ui.temp).replace(".", ",")
  $('min-texto').textContent = ui.min ? formatoDuracion(ui.min * 60000, false) : 'Sin tiempo'
  mostrar('zona-tiempo', !activo)
  mostrar('recetas', !activo)
  mostrar('iniciar', !activo)
  mostrar('cambiar-temp', activo)
  mostrar('cancelar-cambio', activo)
  for (const b of $('recetas').children) {
    b.setAttribute('aria-pressed', String(+b.dataset.temp === ui.temp && +b.dataset.min === ui.min))
  }
}

function elegir(cambio) {
  if ('temp' in cambio) ui.temp = Math.round(Math.max(TEMP_MIN, Math.min(TEMP_MAX, cambio.temp)) * 2) / 2
  if ('min' in cambio) ui.min = Math.max(0, Math.min(72 * 60, cambio.min))
  memoria.setItem('joule.eleccion', JSON.stringify({ temp: ui.temp, min: ui.min }))
  pintar()
}

// --- Botones -----------------------------------------------------------------

for (const r of RECETAS) {
  const b = document.createElement('button')
  b.type = 'button'
  b.dataset.temp = r.temp
  b.dataset.min = r.min
  b.innerHTML = '<b></b><span></span>'
  b.firstChild.textContent = r.nombre
  b.lastChild.textContent = `${r.temp} °C · ${formatoDuracion(r.min * 60000, false)}`
  b.onclick = () => elegir({ temp: r.temp, min: r.min })
  $('recetas').append(b)
}

$('conectar').onclick = conectar
$('iniciar').onclick = iniciar
$('cambiar-temp').onclick = cambiarTemperatura
$('abrir-cambio').onclick = () => { if (joule.objetivo !== null) ui.temp = joule.objetivo; ui.cambiando = true; pintar() }
$('cancelar-cambio').onclick = () => { ui.cambiando = false; pintar() }
$('apagar').onclick = apagar
$('temp-menos').onclick = () => elegir({ temp: ui.temp - 0.5 })
$('temp-mas').onclick = () => elegir({ temp: ui.temp + 0.5 })
$('temp').onchange = (e) => {
  const n = parseFloat(e.target.value.replace(',', '.'))
  elegir({ temp: Number.isFinite(n) ? n : ui.temp })
  e.target.value = String(ui.temp).replace(".", ",")
}
$('temp').onfocus = (e) => e.target.select()
$('min-menos').onclick = () => elegir({ min: ui.min - 15 })
$('min-mas').onclick = () => elegir({ min: ui.min + 15 })
$('empezar-ya').onclick = () => { guardarReloj(empezar(reloj, Date.now())); pintar() }
$('mas-tiempo').onclick = () => { guardarReloj(sumar(reloj, 15 * 60000, Date.now())); pintar() }
$('copiar-direccion').onclick = async (e) => {
  try { await navigator.clipboard.writeText(location.origin + location.pathname); e.target.textContent = 'Dirección copiada' } catch { e.target.textContent = location.origin + location.pathname }
}
$('copiar-registro').onclick = async (e) => {
  try { await navigator.clipboard.writeText(registro.join('\n')); e.target.textContent = 'Copiado' } catch { e.target.textContent = 'No se pudo copiar' }
}
$('desconectar').onclick = () => { if (joule.conectado) { aPropio = true; joule.desconectar() } else { ui.estado = 'desconectado'; pintar() } }
$('olvidar').onclick = () => {
  aPropio = joule.conectado
  joule.olvidar()
  aPropio = false
  ui.estado = 'desconectado'
  ui.aviso = 'Emparejamiento borrado. La próxima vez se pide el botón del Joule.'
  pintar()
}

setInterval(cadaSegundo, 1000)
setInterval(() => { joule.actualizar().catch(() => {}) }, CADA)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  if (ui.estado === 'conectado') { mantenerPantalla(); joule.actualizar().catch(() => {}) }
  pintar()
})

if (!demo && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {})
pintar()
