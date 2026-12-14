CREATE TABLE "head_to_heads" (
	"id" text PRIMARY KEY NOT NULL,
	"task" text NOT NULL,
	"week" text NOT NULL,
	"prompt_id" text NOT NULL,
	"prompt" text NOT NULL,
	"model" text NOT NULL,
	"candidates" jsonb NOT NULL,
	"pick" text,
	"runner_up" text,
	"reason" text NOT NULL,
	"passed_over" jsonb NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "head_to_heads_try_idx" ON "head_to_heads" USING btree ("task","week","prompt_id");--> statement-breakpoint
CREATE INDEX "head_to_heads_week_idx" ON "head_to_heads" USING btree ("week");