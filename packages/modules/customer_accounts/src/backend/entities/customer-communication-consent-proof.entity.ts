import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type {
  CommunicationConsentProofEnding,
  CommunicationConsentProofKind,
  CommunicationConsentProofSource,
  InlineRichText,
} from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import type { ConsentProofAddressEnvelope } from '../services/consent-proof-address-codec.js';

/**
 * The proof of one consent of an anonymised account
 * (`specs/215-product-reviews/contracts/consent-proofs.md` §1), or, since issue #3755, of an erased newsletter
 * subscriber (`kind`), which `newsletter` hands over through `consentProofArchivePort`. The anonymisation moves
 * an account's consent here, and nothing that sends an e-mail or withdraws a consent reads it. Only the address
 * is ever rewritten, when its encryption key changes.
 *
 * An account's proof always has its sales channel, sender, notice and policy link, and none of the newsletter
 * columns; a newsletter proof always has its type and its address (`customer_communication_consent_proofs_kind_chk`).
 *
 * `@GlobalEntity`: the row names no account and no Organization, so no tenant filter can limit it. The
 * lookup asks for an unrestricted administrator itself.
 */
@GlobalEntity()
@Entity({ tableName: 'customer_communication_consent_proofs' })
export class CustomerCommunicationConsentProof {
  [OptionalProps]?:
    | 'kind'
    | 'consentType'
    | 'textRich'
    | 'confirmedAt'
    | 'provenanceKind'
    | 'provenanceId'
    | 'lastEmailAt'
    | 'addressEnvelope';

  /** The consent's own id, so its audit entries still lead to its proof. */
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'string', length: 16 })
  kind: CommunicationConsentProofKind = 'account';

  /** The purpose of an account's consent; the consent's own code for a newsletter consent. */
  @Property({ type: 'string', length: 96 })
  purposeCode!: string;

  /** A newsletter consent's type; `null` for an account's consent. */
  @Property({ type: 'string', length: 16, nullable: true })
  consentType: string | null = null;

  /** `null` when a newsletter consent's channel was not recorded. */
  @Property({ type: 'uuid', nullable: true })
  salesChannelId!: string | null;

  @Property({ type: 'datetime' })
  grantedAt!: Date;

  /** When a newsletter consent's double opt-in was confirmed; `null` without one. */
  @Property({ type: 'datetime', nullable: true })
  confirmedAt: Date | null = null;

  @Property({ type: 'string', length: 16 })
  source!: CommunicationConsentProofSource;

  @Property({ type: 'string', length: 35 })
  language!: string;

  /** `null` when it was not recorded, as with a newsletter consent; so for the two below. */
  @Property({ type: 'string', length: 200, nullable: true })
  senderName!: string | null;

  /** The wording agreed to, as plain text. */
  @Property({ type: 'text' })
  text!: string;

  /** The same wording as rich text, where it was rich (a newsletter consent's); `null` otherwise. */
  @Property({ type: 'json', nullable: true })
  textRich: InlineRichText | null = null;

  @Property({ type: 'text', nullable: true })
  notice!: string | null;

  @Property({ type: 'text', nullable: true })
  privacyPolicyUrl!: string | null;

  /** What the consent was given with, such as an order. Set together with its id. */
  @Property({ type: 'string', length: 32, nullable: true })
  provenanceKind: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  provenanceId: string | null = null;

  @Property({ type: 'datetime' })
  endedAt!: Date;

  @Property({ type: 'string', length: 32 })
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
