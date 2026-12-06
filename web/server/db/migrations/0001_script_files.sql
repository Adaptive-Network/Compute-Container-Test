CREATE TABLE "script_files" (
	"script_id" uuid PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"sub" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"run_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "script_files_file_name" ON "script_files" USING btree ("file_name");