// Keep an entire storage peer in one SQLite-backed Durable Object. Placement
// reservations and room events must share the same synchronous transaction.
export function replicaDB(storage,until) {
  const sql=storage.sql
  // A failed flush makes every read from this object uncertain, including
  // requests from a different connection. Only a new object may recover.
  let failed=false
  function healthy(){if(failed)throw Error('503')}
  return {
    async sync(){
      healthy()
      try {await storage.sync()} catch {failed=true}
      healthy()
    },
    exec(query){sql.exec(query)},
    prepare(query){
      return {
        // The store expects an absent row to return undefined. Several
        // existence checks may also match more than one row.
        get(...args){return sql.exec(query,...args).toArray()[0]},
        all(...args){return sql.exec(query,...args).toArray()},
        run(...args){sql.exec(query,...args)},
      }
    },
    transactionSync(action){
      healthy()
      return storage.transactionSync(()=>{
        if(!(Date.now()<until))throw Error('503')
        return action()
      })
    },
  }
}
