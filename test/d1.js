/** Lo mínimo de D1 que usa el agente, sobre una base en memoria. */
export function d1(base) {
  const prepare = (sql) => {
    const con = (valores) => ({
      lee: /^\s*(SELECT|WITH)\b/i.test(sql),
      bind: (...nuevos) => con(nuevos),
      all: async () => ({ results: base.prepare(sql).all(...valores) }),
      first: async () => base.prepare(sql).get(...valores) ?? null,
      run: async () => base.prepare(sql).run(...valores),
    })
    return con([])
  }
  const batch = async (sentencias) => {
    base.exec("BEGIN")
    try {
      const pasos = []
      for (const sentencia of sentencias) pasos.push(sentencia.lee ? await sentencia.all() : { meta: { changes: Number((await sentencia.run()).changes) } })
      base.exec("COMMIT")
      return pasos
    } catch (error) {
      base.exec("ROLLBACK")
      throw error
    }
  }
  return { prepare, batch }
}
