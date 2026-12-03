CREATE TABLE "auth"."login_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"made_through" uuid NOT NULL,
	"made_by" uuid NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth"."sessions" ADD COLUMN "made_through" uuid;--> statement-breakpoint
ALTER TABLE "auth"."sessions" ADD COLUMN "made_by" uuid;--> statement-breakpoint
ALTER TABLE "auth"."login_links" ADD CONSTRAINT "login_links_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "login_links_made_through_index" ON "auth"."login_links" USING btree ("made_through");--> statement-breakpoint
CREATE INDEX "login_links_made_by_index" ON "auth"."login_links" USING btree ("made_by");--> statement-breakpoint
CREATE INDEX "login_links_expires_at_index" ON "auth"."login_links" USING btree ("expires_at");--> statement-breakpoint
-- auth.sessions holds the team's browsers, a few dozen rows, and the new
-- columns are null in every one, so this is over at once
-- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
ALTER TABLE "auth"."sessions" ADD CONSTRAINT "sessions_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- auth.sessions holds the team's browsers, a few dozen rows, and the new
-- columns are null in every one, so this is over at once
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX "sessions_made_through_index" ON "auth"."sessions" USING btree ("made_through") WHERE "auth"."sessions"."made_through" is not null;--> statement-breakpoint
-- auth.sessions holds the team's browsers, a few dozen rows, and the new
-- columns are null in every one, so this is over at once
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX "sessions_made_by_index" ON "auth"."sessions" USING btree ("made_by") WHERE "auth"."sessions"."made_by" is not null;--> statement-breakpoint
-- auth.sessions holds the team's browsers, a few dozen rows, and the new
-- columns are null in every one, so this is over at once
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE "auth"."sessions" ADD CONSTRAINT "sessions_made_check" CHECK (("auth"."sessions"."made_through" is null) = ("auth"."sessions"."made_by" is null));