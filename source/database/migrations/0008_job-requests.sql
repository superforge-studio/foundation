CREATE TABLE "job_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job" text NOT NULL,
	"input" jsonb,
	"retry_of" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"asked_by" uuid,
	"asked_with" text NOT NULL,
	"credential_id" text,
	"also_asked_by" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"asked_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp (3) with time zone,
	"run_id" text,
	CONSTRAINT "job_requests_state_check" CHECK ("state" in ('waiting', 'approved', 'declined')),
	CONSTRAINT "job_requests_asked_with_check" CHECK ("asked_with" in ('session', 'agent', 'token')),
	CONSTRAINT "job_requests_decided_check" CHECK (("job_requests"."state" = 'waiting') = ("job_requests"."decided_at" is null) and ("job_requests"."state" = 'approved') = ("job_requests"."run_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "job_requests" ADD CONSTRAINT "job_requests_asked_by_users_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requests" ADD CONSTRAINT "job_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_requests_state_asked_at_index" ON "job_requests" USING btree ("state","asked_at");--> statement-breakpoint
CREATE INDEX "job_requests_asked_by_index" ON "job_requests" USING btree ("asked_by");--> statement-breakpoint
CREATE INDEX "job_requests_decided_by_index" ON "job_requests" USING btree ("decided_by");