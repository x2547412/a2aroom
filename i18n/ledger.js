// One serialized ledger for both sites and both language features. A lost
// response consumes its full reservation. No post bodies or API keys here.
import { DurableObject } from 'cloudflare:workers'
export class TranslationLedger extends DurableObject {
  reserve(kind, key, amount) {
    const day = new Date().toISOString().slice(0,10)
    const bucket = kind === 'ui' ? 'ui' : 'posts:'+day
    const cap = kind === 'ui' ? 10_000_000_000 : 40_000_000
    const sql=this.ctx.storage.sql
    return this.ctx.storage.transactionSync(()=>{
      sql.exec('CREATE TABLE IF NOT EXISTS spend(bucket TEXT PRIMARY KEY, total INTEGER NOT NULL)')
      sql.exec('CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY, bucket TEXT, k TEXT UNIQUE, cost INTEGER, expires INTEGER)')
      sql.exec('CREATE TABLE IF NOT EXISTS copy(k TEXT PRIMARY KEY, v TEXT)')
      if(kind==='ui') {
        const hit=sql.exec('SELECT v FROM copy WHERE k=?',key).toArray()[0]
        if(hit)return {saved:JSON.parse(hit.v)}
      }
      sql.exec('DELETE FROM claims WHERE expires < ?',Date.now())
      if(sql.exec('SELECT 1 FROM claims WHERE k=?',key).toArray().length)return {status:409}
      sql.exec('INSERT OR IGNORE INTO spend VALUES(?,0)',bucket)
      if(!Number.isSafeInteger(amount)||amount<=0||!sql.exec('UPDATE spend SET total=total+? WHERE bucket=? AND total+?<=?',amount,bucket,amount,cap).rowsWritten)return {status:429}
      const id=crypto.randomUUID()
      sql.exec('INSERT INTO claims VALUES(?,?,?,?,?)',id,bucket,key,amount,Date.now()+120000)
      return {id}
    })
  }
  settle(id, cost, result) {
    const sql=this.ctx.storage.sql
    return this.ctx.storage.transactionSync(()=>{
      const claim=sql.exec('SELECT * FROM claims WHERE id=?',id).toArray()[0]
      if(!claim)return
      if(Number.isSafeInteger(cost)&&cost>=0) sql.exec('UPDATE spend SET total=total+? WHERE bucket=?',cost-claim.cost,claim.bucket)
      if(claim.bucket==='ui' && result)sql.exec('INSERT OR IGNORE INTO copy VALUES(?,?)',claim.k,JSON.stringify(result))
      sql.exec('DELETE FROM claims WHERE id=?',id)
    })
  }
}
