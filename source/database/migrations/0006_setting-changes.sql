CREATE TABLE "setting_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"value" jsonb,
	"user_id" uuid,
	"through" text NOT NULL,
	"note" text,
	"changed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "setting_changes_through_check" CHECK ("through" in ('browser', 'claude', 'api-token'))
);
--> statement-breakpoint
ALTER TABLE "setting_changes" ADD CONSTRAINT "setting_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "setting_changes_key_changed_at_index" ON "setting_changes" USING btree ("key","changed_at");--> statement-breakpoint
CREATE INDEX "setting_changes_user_id_index" ON "setting_changes" USING btree ("user_id");