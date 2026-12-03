CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid,
	"stage" text NOT NULL,
	"unit" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"audio_sec" double precision DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_window" (
	"game_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"provider_file_id" text,
	"diagnostics" jsonb DEFAULT '{"discardedOutOfWindow":0,"invalidOutputs":0}'::jsonb NOT NULL,
	"error" text,
	"observed" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_window_game_id_idx_pk" PRIMARY KEY("game_id","idx")
);
--> statement-breakpoint
CREATE TABLE "commentary_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"half_key" text NOT NULL,
	"slot_idx" integer NOT NULL,
	"play_id" uuid,
	"speaker" text NOT NULL,
	"template" text NOT NULL,
	"text" text NOT NULL,
	"start_sec" double precision NOT NULL,
	"end_sec" double precision NOT NULL,
	"energy" double precision NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"audio_duration_sec" double precision,
	"attempts" integer DEFAULT 0 NOT NULL,
	"model" text,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commentary_line_gameId_halfKey_slotIdx_unique" UNIQUE("game_id","half_key","slot_idx")
);
--> statement-breakpoint
CREATE TABLE "game" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"setup" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"failed_stage" text,
	"error" text,
	"review_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paused_until" timestamp with time zone,
	"broadcast_status" text DEFAULT 'none' NOT NULL,
	"duration_sec" double precision,
	"final_score" jsonb,
	"ai_cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"stage_timings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_status_check" CHECK ("game"."status" in ('draft','uploading','queued','ingesting','analyzing','scoring','commentating','assembling','ready','needs_review','failed')),
	CONSTRAINT "game_broadcast_status_check" CHECK ("game"."broadcast_status" in ('none','queued','rendering','done','failed'))
);
--> statement-breakpoint
CREATE TABLE "half_inning" (
	"game_id" uuid NOT NULL,
	"half_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "half_inning_game_id_half_key_pk" PRIMARY KEY("game_id","half_key")
);
--> statement-breakpoint
CREATE TABLE "media_asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text DEFAULT '' NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint,
	"duration_sec" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_asset_gameId_kind_ref_unique" UNIQUE("game_id","kind","ref")
);
--> statement-breakpoint
CREATE TABLE "play" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"window_idx" integer NOT NULL,
	"event_idx" integer NOT NULL,
	"seq" integer NOT NULL,
	"t_start" double precision NOT NULL,
	"t_end" double precision NOT NULL,
	"kind" text NOT NULL,
	"pitch_result" text,
	"outcome" text,
	"batter_jersey" text,
	"fielders" text[] DEFAULT '{}'::text[] NOT NULL,
	"runner_moves" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runs" integer,
	"outs_on_play" integer,
	"bunt_attempt" boolean DEFAULT false NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"confidence" double precision NOT NULL,
	"source" text NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"state_before" jsonb,
	"state_after" jsonb,
	"model" text,
	"prompt_version" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "play_gameId_windowIdx_eventIdx_unique" UNIQUE("game_id","window_idx","event_idx")
);
--> statement-breakpoint
CREATE TABLE "scorebug_reading" (
	"game_id" uuid NOT NULL,
	"t_sec" double precision NOT NULL,
	"state" jsonb NOT NULL,
	CONSTRAINT "scorebug_reading_game_id_t_sec_pk" PRIMARY KEY("game_id","t_sec")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "stage_progress" (
	"game_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"done" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stage_progress_game_id_stage_pk" PRIMARY KEY("game_id","stage")
);
--> statement-breakpoint
CREATE TABLE "upload" (
	"game_id" uuid PRIMARY KEY NOT NULL,
	"upload_id" text NOT NULL,
	"storage_key" text NOT NULL,
	"file_name" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"last_modified" bigint,
	"content_type" text NOT NULL,
	"part_size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_call" ADD CONSTRAINT "ai_call_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_window" ADD CONSTRAINT "analysis_window_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commentary_line" ADD CONSTRAINT "commentary_line_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commentary_line" ADD CONSTRAINT "commentary_line_play_id_play_id_fk" FOREIGN KEY ("play_id") REFERENCES "public"."play"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game" ADD CONSTRAINT "game_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "half_inning" ADD CONSTRAINT "half_inning_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play" ADD CONSTRAINT "play_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorebug_reading" ADD CONSTRAINT "scorebug_reading_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_progress" ADD CONSTRAINT "stage_progress_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload" ADD CONSTRAINT "upload_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_user_id_index" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_call_game_id_index" ON "ai_call" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "ai_call_created_at_index" ON "ai_call" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "commentary_line_game_id_start_sec_index" ON "commentary_line" USING btree ("game_id","start_sec");--> statement-breakpoint
CREATE INDEX "game_owner_id_created_at_index" ON "game" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "game_status_updated_at_index" ON "game" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "play_game_id_seq_index" ON "play" USING btree ("game_id","seq");--> statement-breakpoint
CREATE INDEX "session_user_id_index" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_index" ON "verification" USING btree ("identifier");