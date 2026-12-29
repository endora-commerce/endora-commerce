import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { CommunicationConsentProofEnding, CommunicationConsentSource } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { ConsentProofAddressEnvelope } from '../services/consent-proof-address-codec.js';

/**
 * The proof of one consent of an anonymised account
 * (`specs/215-product-reviews/contracts/consent-proofs.md` §1). The anonymisation moves the consent here, and
 * nothing that sends an e-mail or withdraws a consent reads it. Only the address is ever rewritten, when its
 * encryption key changes.
 *
 * `@GlobalEntity`: the row names no account and no Organization, so no tenant filter can limit it. The
 * lookup asks for an unrestricted administrator itself.
 */
@GlobalEntity()
@Entity({ tableName: 'customer_communication_consent_proofs' })
export class CustomerCommunicationConsentProof {
  [OptionalProps]?: 'provenanceKind' | 'provenanceId' | 'lastEmailAt' | 'addressEnvelope';

  /** The consent's own id, so its audit entries still lead to its proof. */
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'string', length: 96 })
  purposeCode!: string;

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'datetime' })
  grantedAt!: Date;

  @Property({ type: 'string', length: 16 })
  source!: CommunicationConsentSource;

  @Property({ type: 'string', length: 35 })
  language!: string;

  @Property({ type: 'string', length: 200 })
  senderName!: string;

  @Property({ type: 'text' })
  text!: string;

  @Property({ type: 'text' })
  notice!: string;

  @Property({ type: 'text' })
  privacyPolicyUrl!: string;

  /** What the consent was given with, such as an order. Set together with its id. */
  @Property({ type: 'string', length: 32, nullable: true })
  provenanceKind: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  provenanceId: string | null = null;

  @Property({ type: 'datetime' })
  endedAt!: Date;

  @Property({ type: 'string', length: 16 })
  ending!: CommunicationConsentProofEnding;

  @Property({ type: 'datetime', nullable: true })
  lastEmailAt: Date | null = null;

  /** The customer's e-mail address, encrypted for this row; `null` when no key was configured. */
  @Property({ type: 'json', nullable: true })
  addressEnvelope: ConsentProofAddressEnvelope | null = null;

  @Property({ type: 'datetime' })
  archivedAt!: Date;

  /** `consentProofDeleteAfter`, fixed when the proof is archived. */
  @Property({ type: 'datetime' })
  deleteAfter!: Date;
}
