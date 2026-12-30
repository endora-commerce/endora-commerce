import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogReturnableReadPort } from '@endora-commerce/contracts';

/** `catalogReturnableReadPort` — whether any product of the shop may be returned (issue #905). */
export class CatalogReturnableReadService implements CatalogReturnableReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async anyReturnable(): Promise<boolean> {
    const [row] = await this.emFactory().execute<Array<{ found: boolean }>>(
      `select exists (
         select 1 from "products" p
         where p."deleted_at" is null and p."archived_at" is null
           and (p."returnable"
             or exists (select 1 from "product_channel_scopes" s where s."product_id" = p."id" and s."returnable"))
       ) as found`,
    );
    return row?.found === true;
  }
}
