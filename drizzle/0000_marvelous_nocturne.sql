CREATE TABLE "global_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"min_message_interval" integer DEFAULT 1000,
	"max_message_interval" integer DEFAULT 5000,
	"max_messages_per_turn" integer DEFAULT 3,
	"max_consecutive_msg_count" integer DEFAULT 5,
	"max_group_members" integer DEFAULT 50,
	"scaling_factor" double precision DEFAULT 1,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "group_chats" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_chat_id" integer,
	"owner_id" integer,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "links" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_session_id" integer NOT NULL,
	"link_type" text NOT NULL,
	"target_session_id" integer,
	"target_group_chat_id" integer,
	"config" jsonb
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer,
	"is_active" boolean DEFAULT true,
	"is_owned" boolean DEFAULT true,
	"fingerprint" text NOT NULL,
	"phone_number" text,
	"proxy" jsonb,
	"total_messages_sent" integer DEFAULT 0,
	"total_messages_received" integer DEFAULT 0,
	"activity" jsonb,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "sessions_phone_number_unique" UNIQUE("phone_number")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"api_key" text,
	"role" text DEFAULT 'admin',
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_api_key_unique" UNIQUE("api_key")
);
--> statement-breakpoint
ALTER TABLE "group_chats" ADD CONSTRAINT "group_chats_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_source_session_id_sessions_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_target_session_id_sessions_id_fk" FOREIGN KEY ("target_session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_target_group_chat_id_group_chats_id_fk" FOREIGN KEY ("target_group_chat_id") REFERENCES "public"."group_chats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;