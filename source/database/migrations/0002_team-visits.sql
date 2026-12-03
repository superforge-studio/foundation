ALTER TABLE "analytics_visits" ADD COLUMN "team" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The visits kept before the flag was: each one with a user was one of the
-- team's, since only the team are users. A visitor the site didn't remember
-- was kept with no user, so their visits can't be told and stay as they are
UPDATE "analytics_visits" SET "team" = true WHERE "user_id" IS NOT NULL;
