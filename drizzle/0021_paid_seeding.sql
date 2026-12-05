CREATE TABLE "seeding_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"url" text NOT NULL,
	"method" text NOT NULL,
	"status" integer,
	"content_type" text,
	"bytes" integer,
	"output_hash" text,
	"latency_ms" integer,
	"network" text,
	"transaction" text,
	"price_usd" double precision,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seeding_results" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"url" text NOT NULL,
	"outcome" text NOT NULL,
	"review_id" text,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "price_usd" double precision;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "pay_to" text;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "payer_wallet" text;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "payment_transaction" text;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD COLUMN "error" text;--> statement-breakpoint
CREATE INDEX "seeding_calls_request_idx" ON "seeding_calls" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seeding_results_endpoint_idx" ON "seeding_results" USING btree ("request_id","url");--> statement-breakpoint
CREATE INDEX "seeding_requests_status_idx" ON "seeding_requests" USING btree ("status");--> statement-breakpoint
ALTER TABLE "seeding_requests" ADD CONSTRAINT "seeding_requests_payment_reference_unique" UNIQUE("payment_reference");