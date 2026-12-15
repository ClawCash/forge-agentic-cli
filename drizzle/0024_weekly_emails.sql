CREATE TABLE "weekly_email_prefs" (
	"email" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"off_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekly_email_prefs_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "weekly_emails" (
	"id" text PRIMARY KEY NOT NULL,
	"week" text NOT NULL,
	"domain" text NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"kind" text,
	"subject" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "weekly_emails_week_idx" ON "weekly_emails" USING btree ("week");