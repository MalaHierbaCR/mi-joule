// Reloj de cocción. Guarda la hora de fin, no los segundos que faltan, así
// sigue bien aunque el iPhone se bloquee o la app se cierre.

export const crearReloj = (duracion) => ({ duracion, fin: null, avisado: false })

export const empezar = (r, ahora) => ({ ...r, fin: ahora + r.duracion, avisado: false })

export const restante = (r, ahora) => (r.fin ? Math.max(0, r.fin - ahora) : r.duracion)

export const vencido = (r, ahora) => !!r.fin && ahora >= r.fin

// Si ya había terminado, el tiempo extra cuenta desde ahora.
export function sumar(r, ms, ahora) {
  const duracion = r.duracion + ms
  if (!r.fin) return { ...r, duracion }
  return { duracion, fin: Math.max(r.fin, ahora) + ms, avisado: false }
}

export function formatoDuracion(ms, conSegundos = true) {
  const total = Math.ceil(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (!conSegundos) return [h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(' ')
  const dos = (n) => String(n).padStart(2, '0')
  return h ? `${h}:${dos(m)}:${dos(s)}` : `${m}:${dos(s)}`
}
