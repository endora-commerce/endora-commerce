import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `specs/193-admin-form-extensions/` T088, D-300.10 as amended by D-300.31 — the
 * inventory of every place that declares a write buyer self-service.
 *
 * The flag skips a deployment's tightened field rules, and it is honoured on any
 * `system` or `customer` actor with no acting admin, so server code running as
 * `system` could declare itself a buyer. Review is what holds it to the
 * storefront, and this list is what review reads: a new source that sets the
 * flag reds this test until it is added here with the storefront route it
 * serves.
 */

const REPOSITORY = resolve(__dirname, '../../../..');
const ROOTS = ['packages/modules', 'backend/src'];
/**
 * The flag set or carried in any spelling the source can hold: a property with
 * any value, a shorthand property, an optional member, an assignment. What it
 * cannot see is an object that carries the flag under another name and is
 * spread onto a Command (`...options`) or a computed key; review holds those,
 * and every such forwarder today also names the flag in one of these forms.
 */
const FLAG = /\bbuyerSelfService\s*(?:\??:|,|\}|=(?!=))/;

/** Every source that sets the flag, and why — the storefront write behind it. */
const EXPECTED: Readonly<Record<string, string>> = {
  'packages/modules/organizations/src/backend/commands/join-request-create.command.ts':
    'organization.join_request.create from the registration origin — POST /api/v1/organizations/register on the join path (191 R-10); the port origin does not set it.',
  'packages/modules/organizations/src/backend/commands/register-organization.command.ts':
    'organization.register — POST /api/v1/organizations/register, the storefront business registration.',
  'packages/modules/organizations/src/backend/services/invitation-service.ts':
    'the invitation acceptance — POST /api/v1/organizations/invitations/accept and its path form, through CustomerAccountCommandPort.create, claimed with its caller grant in the options (189 D-296.15).',
  'packages/modules/customers/src/backend/services/customer-registration-service.ts':
    'createStandalone — POST /api/v1/customers/register, the storefront individual registration; the only caller passing the option, with its caller grant (189 D-296.15).',
  'packages/modules/customer_accounts/src/backend/services/customer-account-command-port.ts':
    'checks the caller grant of create’s and createStandalone’s option, then puts the owner’s own grant on the Command (189 D-296.15); sets nothing on its own.',
  'packages/modules/customer_accounts/src/backend/commands/customer-account-register-standalone.command.ts':
    'puts the caller’s option on customer_account.register_standalone; sets nothing on its own.',
  'packages/modules/customer_accounts/src/backend/commands/customer-account-create.command.ts':
    'puts the grant the port hands it — after checking the invitation acceptance’s caller grant — on customer_account.create; sets nothing on its own.',
  'packages/modules/customer_accounts/src/backend/commands/customer-account-register-social.command.ts':
    'customer_account.register_social — the federated sign-in the storefront starts (mfa’s social login).',
  // `specs/189-command-middleware/` D-296.14 — the claim is the kernel's grant,
  // asked by the owner's `registerModule` and handed to its factories.
  'packages/modules/customer_accounts/src/backend/index.ts':
    'asks the kernel for the grants of its three buyerSelfServiceActions and hands them to the factories above; sets nothing on its own.',
  // `specs/189-command-middleware/` D-296.15 — a caller's grant, asked by its
  // `registerModule` and handed to the service that calls the owner's port.
  // `customer-account-ports.ts` left the list: `prepareCreate` carries no claim.
  'packages/modules/customers/src/backend/plugin.ts':
    'hands registerModule’s caller grant of customer_account.register_standalone to the registration service above; sets nothing on its own.',
  'packages/modules/organizations/src/backend/plugin.ts':
    'hands registerModule’s caller grant of customer_account.create to the invitation service above; sets nothing on its own.',
  'packages/modules/organizations/src/backend/services/registration-service.ts':
    'hands registerModule’s grants to organization.register and the registration-origin join request above; sets nothing on its own.',
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the inventory’s matcher (193 #2037 review)', () => {
  it('sees the flag however it is spelled, not only as a literal `true`', () => {
    for (const source of [
      'buyerSelfService: true,',
      'buyerSelfService: flag,',
      '{ action, buyerSelfService }',
      '{ buyerSelfService, run }',
      'command.buyerSelfService = isBuyer;',
      'readonly buyerSelfService?: true;',
    ]) {
      expect(FLAG.test(source), source).toBe(true);
    }
    for (const source of ['buyerSelfServiceActions: []', 'if (options.buyerSelfService === true)', '// declares `buyerSelfService` (D-300.3)']) {
      expect(FLAG.test(source), source).toBe(false);
    }
  });
});

describe('every source declaring a write buyer self-service (193 T088)', () => {
  it('is in the inventory, with the storefront write it serves', () => {
    const found = ROOTS.flatMap((root) => sources(join(REPOSITORY, root)))
      .filter((path) => FLAG.test(readFileSync(path, 'utf8')))
      .map((path) => relative(REPOSITORY, path))
      .sort();
    expect(found).toEqual(Object.keys(EXPECTED).sort());
  });
});
