ALTER TABLE "users" DROP CONSTRAINT "users_api_key_unique";--> statement-breakpoint
ALTER TABLE "group_chats" ALTER COLUMN "group_chat_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "api_key";