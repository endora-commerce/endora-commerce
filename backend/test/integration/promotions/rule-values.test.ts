import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #3808 — a write whose condition holds values its operator does not read is refused, for a
 * promotion and for a saved rule. A rule stored before is not touched: it loads, and an edit of the
 * rest of the promotion that sends it back unchanged is accepted.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const cart = (op: string, values: unknown[]) => ({ kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op, values });

describe('the values of a promotion rule fit their operator (issue #3808)', () => {
  let h: BackendServerHandle;
  let languageBefore: string | null = null;
  const created = { promotions: [] as string[], rules: [] as string[] };

  beforeAll(async () => {
    h = await setupBackendServer();
    languageBefore = await setLanguage('pl');
  }, 60_000);

  afterAll(async () => {
    if (h) {
      await setLanguage(languageBefore);
      const connection = h.em().getConnection();
      await connection.execute(`delete from "promotions" where "id" = any(?::uuid[])`, [`{${created.promotions.join(',')}}`]);
      await connection.execute(`delete from "promotion_rules" where "id" = any(?::uuid[])`, [`{${created.rules.join(',')}}`]);
    }
    await teardownBackendServer(h);
  });

  async function setLanguage(value: string | null): Promise<string | null> {
    const em = h.em().fork();
    const user = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    const before = user.preferredLanguage ?? null;
    user.preferredLanguage = value;
    await em.flush();
    return before;
  }
  const call = (method: 'POST' | 'PUT' | 'GET', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url, cookies: ADMIN, ...(payload ? { payload } : {}) });
  const promotion = (rule: unknown) => ({
    name: `Rule values ${randomUUID().slice(0, 8)}`,
    action: { type: 'percentage_off_cart', percent: 10 },
    isActive: false,
    rule,
  });
  async function create(rule: unknown): Promise<string> {
    const response = await call('POST', '/api/v1/admin/promotions', promotion(rule));
    expect(response.statusCode, response.body).toBe(201);
    const { id } = (response.json() as { data: { id: string } }).data;
    created.promotions.push(id);
    return id;
  }

  it.each([
    ['two values for "from"', cart('gte', [500, 50]), 'too_many_values', 'gte', 'Warunek ma kilka wartości, a jego operator korzysta z jednej. Zostaw jedną wartość i zapisz ponownie.'],
    ['one value for "between"', cart('between', [500]), 'two_values_needed', 'between', '„Między” wymaga dwóch wartości: najniższej i najwyższej.'],
    ['text that is no number', cart('gte', ['1.500,50']), 'not_a_number', 'gte', 'Warunek porównuje kwotę z czymś, co nie jest liczbą. Wpisz liczbę, na przykład 500,50.'],
  ])('refuses %s, in a promotion and in a saved rule', async (_, rule, code, op, sentence) => {
    const nested = { kind: 'group', op: 'AND', children: [{ kind: 'all' }, rule] };
    for (const response of [
      await call('POST', '/api/v1/admin/promotions', promotion(nested)),
      await call('POST', '/api/v1/admin/promotion-rules', { name: `Values ${randomUUID()}`, definition: rule }),
    ]) {
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'PROMOTION_RULE_VALUES_INVALID', message: sentence, details: { code, ruleField: 'cartTotal', op } },
      });
    }
  });

  it('accepts "is" with several choices of a list field, and a range', async () => {
    await create({
      kind: 'group',
      op: 'AND',
      children: [
        { kind: 'condition', field: { kind: 'builtin', key: 'paymentMethod' }, op: 'eq', values: ['card', 'transfer'] },
        cart('between', [10.5, 20.5]),
      ],
    });
  });

  it('keeps a stored rule as it is until somebody changes it', async () => {
    const id = await create(cart('gte', [500]));
    const wrong = cart('gte', [500, 50]);
    await h.em().getConnection().execute(`update "promotions" set "rule_definition" = ?::jsonb where "id" = ?`, [JSON.stringify(wrong), id]);

    const read = await call('GET', `/api/v1/admin/promotions/${id}`);
    expect((read.json() as { data: { rule: unknown } }).data.rule).toEqual(wrong);
    const renamed = await call('PUT', `/api/v1/admin/promotions/${id}`, promotion(wrong));
    expect(renamed.statusCode, renamed.body).toBe(200);
    const changed = await call('PUT', `/api/v1/admin/promotions/${id}`, promotion(cart('gte', [500, 60])));
    expect(changed.statusCode).toBe(400);
  });

  it('holds an edit of a saved rule to the same', async () => {
    const response = await call('POST', '/api/v1/admin/promotion-rules', { name: `Values ${randomUUID()}`, definition: cart('gte', [500]) });
    const { id, name } = (response.json() as { data: { id: string; name: string } }).data;
    created.rules.push(id);
    const refused = await call('PUT', `/api/v1/admin/promotion-rules/${id}`, { name, definition: cart('lt', [500, 50]) });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ error: { code: 'PROMOTION_RULE_VALUES_INVALID' } });
  });
});
