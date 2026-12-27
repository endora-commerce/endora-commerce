import { Migration } from '@mikro-orm/migrations';

/**
 * Saved views on *My Tasks* (issue #502): a view names the screen it was saved
 * on, `tasks` (the Tasks list and board) or `mine`. Every view saved before
 * this migration was saved on Tasks and stays there, by the column's default.
 *
 * A name is one owner's **per screen**: a person is never told that a name is
 * taken by a view the screen in front of them does not list.
 */
export class Migration20261226T235719TasksMyTasksViews extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "task_list_saved_views" add column "screen" varchar(16) not null default 'tasks';`);
    this.addSql(
      `alter table "task_list_saved_views" add constraint "task_list_saved_views_screen_check" check ("screen" in ('tasks', 'mine'));`,
    );
    this.addSql('drop index "task_list_saved_views_owner_name_unique";');
    this.addSql(
      `create unique index "task_list_saved_views_owner_screen_name_unique" on "task_list_saved_views" ("owner_admin_user_id", "screen", lower("name"));`,
    );
  }

  /** The former schema has no screen to tell them apart by, so the views of *My Tasks* go. */
  override async down(): Promise<void> {
    this.addSql(`delete from "task_list_saved_views" where "screen" = 'mine';`);
    this.addSql('drop index "task_list_saved_views_owner_screen_name_unique";');
    this.addSql(
      `create unique index "task_list_saved_views_owner_name_unique" on "task_list_saved_views" ("owner_admin_user_id", lower("name"));`,
    );
    this.addSql('alter table "task_list_saved_views" drop column "screen";');
  }
}
