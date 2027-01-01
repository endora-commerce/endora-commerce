import { Migration } from '@mikro-orm/migrations';

/**
 * `staff_announcements` — the whole schema of the module, in one migration
 * (`specs/212-staff-announcements/data-model.md` §1–§3).
 *
 * Three tables: the announcement, the recipient selection as the author chose
 * it, and one row per person it was delivered to, carrying their read record.
 *
 * **No foreign key leaves the module.** Admin users and roles are held by id
 * only, as the bell's own tables do, so an erasure can null a reference and the
 * module can be detached. The only foreign keys are internal: an audience entry
 * cascades with its (draft) announcement; a recipient row does not, because a
 * published announcement is never deleted and a draft has no recipients.
 *
 * Registration is a regeneration: run
 * `pnpm --filter backend run composer:generate` and commit the result.
 */
export class Migration20261214T144650StaffAnnouncementsInit extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "staff_announcements" (
        "id" uuid not null default gen_random_uuid(),
        "title" varchar(200) not null default '',
        "body" text not null default '',
        "status" varchar(16) not null default 'draft',
        "requires_acknowledgement" boolean not null,
        "author_admin_user_id" uuid not null,
        "recipient_count" integer null,
        "published_at" timestamptz null,
        "published_by_admin_user_id" uuid null,
        "withdrawn_at" timestamptz null,
        "withdrawn_by_admin_user_id" uuid null,
        "version" integer not null default 1,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        constraint "staff_announcements_pkey" primary key ("id"),
        constraint "staff_announcements_status_check"
          check ("status" in ('draft', 'published', 'withdrawn')),
        constraint "staff_announcements_published_check"
          check ("status" = 'draft' or ("published_at" is not null and "recipient_count" is not null)),
        constraint "staff_announcements_withdrawn_check"
          check ("status" <> 'withdrawn' or "withdrawn_at" is not null)
      );
    `);
    // The management list filtered by status, newest publication first.
    this.addSql(
      `create index "staff_announcements_status_published_at_index" on "staff_announcements" ("status", "published_at" desc);`,
    );
    // The management list's cursor.
    this.addSql(
      `create index "staff_announcements_created_at_id_index" on "staff_announcements" ("created_at" desc, "id" desc);`,
    );

    this.addSql(`
      create table "staff_announcement_audience_entries" (
        "id" uuid not null default gen_random_uuid(),
        "announcement_id" uuid not null,
        "kind" varchar(32) not null,
        "ref_id" uuid null,
        "label_snapshot" varchar(255) null,
        "position" smallint not null,
        constraint "staff_announcement_audience_entries_pkey" primary key ("id"),
        constraint "staff_announcement_audience_entries_announcement_id_foreign"
          foreign key ("announcement_id") references "staff_announcements" ("id") on delete cascade
      );
    `);
    this.addSql(
      `create index "staff_announcement_audience_entries_announcement_id_position_index" on "staff_announcement_audience_entries" ("announcement_id", "position");`,
    );

    this.addSql(`
      create table "staff_announcement_recipients" (
        "id" uuid not null default gen_random_uuid(),
        "announcement_id" uuid not null,
        "admin_user_id" uuid null,
        "role_id_at_publication" uuid null,
        "role_name_at_publication" varchar(255) null,
        "first_read_at" timestamptz null,
        "acknowledged_at" timestamptz null,
        "inactive_at_withdrawal" boolean null,
        "erased_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        constraint "staff_announcement_recipients_pkey" primary key ("id"),
        constraint "staff_announcement_recipients_announcement_id_foreign"
          foreign key ("announcement_id") references "staff_announcements" ("id"),
        constraint "staff_announcement_recipients_ack_after_read_check"
          check ("acknowledged_at" is null or "first_read_at" is not null),
        constraint "staff_announcement_recipients_erased_check"
          check (
            "erased_at" is null or (
              "admin_user_id" is null and "first_read_at" is null and "acknowledged_at" is null
              and "role_id_at_publication" is null and "role_name_at_publication" is null
            )
          ),
        constraint "staff_announcement_recipients_person_check"
          check ("erased_at" is not null or "admin_user_id" is not null)
      );
    `);
    // One row per person per announcement; erased rows (null person) are exempt.
    this.addSql(
      `create unique index "staff_announcement_recipients_announcement_id_admin_user_id_unique" on "staff_announcement_recipients" ("announcement_id", "admin_user_id") where "admin_user_id" is not null;`,
    );
    // My announcements (FR-011).
    this.addSql(
      `create index "staff_announcement_recipients_admin_user_id_created_at_index" on "staff_announcement_recipients" ("admin_user_id", "created_at" desc);`,
    );
    // The report and the list's progress.
    this.addSql(
      `create index "staff_announcement_recipients_announcement_id_index" on "staff_announcement_recipients" ("announcement_id");`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "staff_announcement_recipients";`);
    this.addSql(`drop table if exists "staff_announcement_audience_entries";`);
    this.addSql(`drop table if exists "staff_announcements";`);
  }
}
