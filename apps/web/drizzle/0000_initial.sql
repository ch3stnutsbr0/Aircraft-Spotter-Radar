CREATE TABLE `collections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`airport` text NOT NULL,
	`board` text NOT NULL,
	`status` text NOT NULL,
	`source_run_id` text,
	`window_start` integer NOT NULL,
	`window_end` integer NOT NULL,
	`received_at` integer NOT NULL,
	`pages` integer NOT NULL,
	`flights` integer NOT NULL,
	`truncated` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `collections_source_run_id_unique` ON `collections` (`source_run_id`);--> statement-breakpoint
CREATE TABLE `daily_sightings` (
	`airport` text NOT NULL,
	`local_date` text NOT NULL,
	`registration` text NOT NULL,
	`aircraft_type` text NOT NULL,
	`operator_icao` text NOT NULL,
	`arrivals` integer NOT NULL,
	`departures` integer NOT NULL,
	PRIMARY KEY(`airport`, `local_date`, `registration`, `aircraft_type`, `operator_icao`)
);
--> statement-breakpoint
CREATE INDEX `daily_sightings_registration_idx` ON `daily_sightings` (`airport`,`registration`);--> statement-breakpoint
CREATE INDEX `daily_sightings_aircraft_type_idx` ON `daily_sightings` (`airport`,`aircraft_type`);--> statement-breakpoint
CREATE TABLE `flights` (
	`movement_id` text PRIMARY KEY NOT NULL,
	`collection_id` integer NOT NULL,
	`airport` text NOT NULL,
	`movement_type` text NOT NULL,
	`ident` text NOT NULL,
	`operator_icao` text,
	`registration` text,
	`aircraft_type` text,
	`origin_airport` text,
	`destination_airport` text,
	`scheduled_departure_time` integer,
	`scheduled_arrival_time` integer,
	`estimated_departure_time` integer,
	`estimated_arrival_time` integer,
	`actual_departure_time` integer,
	`actual_arrival_time` integer,
	`status` text NOT NULL,
	`cancelled` integer NOT NULL,
	`diverted` integer NOT NULL,
	`first_received_at` integer NOT NULL,
	`last_received_at` integer NOT NULL,
	`counted` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `flights_first_received_at_idx` ON `flights` (`first_received_at`);