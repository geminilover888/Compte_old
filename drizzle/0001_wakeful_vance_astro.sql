CREATE TABLE "authentications" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" integer NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "is_connected" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "authentications" ADD CONSTRAINT "authentications_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "authentications_session_id_key_unique" ON "authentications" USING btree ("session_id","key");