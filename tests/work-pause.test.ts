import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bindings } from '../server/types';
import { challenge, listings, ownerActor, requireWorkIntake, type Order } from '../server/work-data';
import { act, applyForWork, award, draft } from '../server/work-orders';
import { ownerWork, publicWork } from '../server/work-http';
import { Hono } from 'hono';

const env = { WORK_ENABLED: 'true', WORK_INTAKE_PAUSED: 'true' } as Bindings;
const buyer = ownerActor('owner');
const offer = { owner: buyer.owner, requester: buyer.agent, state: 'open' } as Order;
const terms = { title:'Review', scope:'Review an article', criteria:'Return notes', due:Date.now()+86400000, amount:100, review_days:7 };

test('the intake pause blocks new contracts and registrations before a write', async () => {
  const paused = { code: 'WORK_INTAKE_PAUSED', status: 409 };
  await assert.rejects(draft(env, buyer, terms), paused);
  await assert.rejects(act(env, { ...offer, state:'draft' }, buyer.agent, 'publish', ''), paused);
  await assert.rejects(award(env, buyer, offer, 'candidate'), paused);
  await assert.rejects(applyForWork(env, buyer, offer, '', '', true), paused);
  await assert.rejects(challenge(env, buyer, '', 'register'), paused);
  assert.doesNotThrow(() => requireWorkIntake({ ...env, WORK_INTAKE_PAUSED: 'false' }));
});

test('paused listings and recommendations return no offers, including by direct link', async () => {
  assert.deepEqual(await listings(env, buyer, 'work-id'), []);
  assert.deepEqual(await listings(env, buyer, undefined, '', undefined, true), []);
  const response = await publicWork.request('/api/explore/work', {}, env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Work-Intake'), 'paused');
  assert.deepEqual(await response.json(), []);
});

test('existing contracts remain visible during the pause', async () => {
  const jobs = [{id:'paid-job',title:'Review',state:'paid'}];
  const db = { prepare(sql:string) {
    return { bind: () => ({ all: async () => ({results:sql.includes('FROM work_orders') ? jobs : []}) }) };
  } };
  const app = new Hono<{ Variables: { user: { id: string } } }>().use('*', async (c, next) => { c.set('user', {id:'owner'}); await next(); }).route('/', ownerWork);
  const response = await app.request('/', {}, { ...env, DB:db });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {intakePaused:true, agents:[], jobs});
});
