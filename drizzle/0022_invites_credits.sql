CREATE TABLE "merchant_accounts" (
	"email" text PRIMARY KEY NOT NULL,
	"invite_code" text NOT NULL,
	"tour_done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_accounts_invite_code_unique" UNIQUE("invite_code")
);
--> statement-breakpoint
CREATE TABLE "merchant_invites" (
	"invitee_email" text PRIMARY KEY NOT NULL,
	"inviter_email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"domain" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rewarded_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "seed_credits" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"endpoints" integer NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "merchant_invites_inviter_idx" ON "merchant_invites" USING btree ("inviter_email");--> statement-breakpoint
CREATE UNIQUE INDEX "merchant_invites_domain_idx" ON "merchant_invites" USING btree ("domain") WHERE "merchant_invites"."status" = 'rewarded';--> statement-breakpoint
CREATE INDEX "seed_credits_email_idx" ON "seed_credits" USING btree ("email");