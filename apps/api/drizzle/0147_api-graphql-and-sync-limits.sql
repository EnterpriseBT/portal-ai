-- destructive-ok: widening the method CHECK to admit 'GRAPHQL'; the new (superset) CHECK is re-added below, so every existing row still satisfies it (#1164).
ALTER TABLE "api_endpoint_configs" DROP CONSTRAINT "api_endpoint_configs_method_check";--> statement-breakpoint
-- destructive-ok: widening the pagination CHECK to admit 'relay'; the new (superset) CHECK is re-added below, so every existing row still satisfies it (#1164).
ALTER TABLE "api_endpoint_configs" DROP CONSTRAINT "api_endpoint_configs_pagination_check";--> statement-breakpoint
ALTER TABLE "api_endpoint_configs" ADD COLUMN "graphql" jsonb;--> statement-breakpoint
ALTER TABLE "connector_instances" ADD COLUMN "last_sync_truncation" jsonb;--> statement-breakpoint
ALTER TABLE "api_endpoint_configs" ADD CONSTRAINT "api_endpoint_configs_method_check" CHECK ("api_endpoint_configs"."method" IN ('GET', 'POST', 'GRAPHQL'));--> statement-breakpoint
ALTER TABLE "api_endpoint_configs" ADD CONSTRAINT "api_endpoint_configs_pagination_check" CHECK ("api_endpoint_configs"."pagination" IN ('none', 'pageOffset', 'cursor', 'linkHeader', 'linkBody', 'relay'));