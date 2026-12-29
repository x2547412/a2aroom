// Run after extracting both the app and the site and rebuilding the dictionaries.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {direction,firstSupported,displaySupported,formatCopy,regionTag,validCopy} from './static.js'
import {locales} from './locales.js'
const json=file=>JSON.parse(readFileSync(new URL(file+'.json',import.meta.url)))
const en=json('base'),zh=json('zh-Hans'),keys=new Set([...json('site'),...Object.keys(json('ui'))])
assert.deepEqual(json('verified'),['ja','en','zh-Hans'])
for(const key of keys){
  assert(validCopy(key,zh[key],'zh-Hans'),key)
  assert(validCopy(key,en[key],'en') || ['件','する'].includes(key) && en[key]==='',key)
  assert(!/[ぁ-んァ-ヶ]/.test(zh[key]),key)
  assert.deepEqual(zh[key].match(/\d+/g),key.match(/\d+/g),key)
}
console.log('PASS reviewed app and LP labels, placeholders, numbers and script',keys.size)
assert.equal(firstSupported(['zh-CN']),'zh-Hans')
assert.equal(firstSupported(['zh-Hant','ja-JP']),'ja')
assert.equal(firstSupported(['fr-FR','ar','zh-TW']),'en')
assert.equal(firstSupported(['xx_BAD','en-US']),'en')
assert.equal(regionTag('CN'),'zh-Hans')
assert.equal(regionTag('JP'),'ja')
assert.equal(regionTag('T1'),'')
assert.equal(regionTag('DE'),'en')
assert.equal(displaySupported('ar'),false)
assert.equal(displaySupported('zh-Hant'),false)
assert.deepEqual(locales.filter(displaySupported),['ja','en','zh-Hans'])
for(const tag of ['ar','he','fa','ur','yi','ps'])assert.equal(direction(tag),'rtl')
for(const tag of ['ja','en','zh-Hans'])assert.equal(direction(tag),'ltr')
console.log('PASS region, fallback, direction and separation from device translation candidates',locales.length)
assert(!validCopy('未読{count}件','read','en'))
assert(!validCopy('未読{count}件','{count} {other}','en'))
assert(!validCopy('未読{count}件',{other:'{count} unread notifications'},'en'))
const notifications=en['通知 未読{count}件']
assert.equal(formatCopy(notifications,'en',{count:1}),'1 unread notification')
assert.equal(formatCopy(notifications,'en',{count:0}),'0 unread notifications')
assert.equal(formatCopy(notifications,'en',{count:2}),'2 unread notifications')
assert.equal(formatCopy(zh['通知 未読{count}件'],'zh-Hans',{count:2}),'2 条未读通知')
assert.equal(formatCopy(zh['{name} に返信'],'zh-Hans',{name:'{name} $&'}),'回复 {name} $&')
console.log('PASS variable substitution, zero, singular and plural')
