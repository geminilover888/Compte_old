ALTER TABLE "global_config" ADD COLUMN "scaling_ceiling" integer DEFAULT 60;--> statement-breakpoint
ALTER TABLE "global_config" ADD COLUMN "scaling_ceiling_increment" integer DEFAULT 10;--> statement-breakpoint
ALTER TABLE "global_config" ADD COLUMN "max_links_per_user" integer DEFAULT 100;