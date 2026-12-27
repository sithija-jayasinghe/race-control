-- Commands stored before Race Control hid the text written inside them (SPEC section 6). Can't be undone.
-- Simpler than src/lib/shorten-command.ts, so it removes more: only the first line stays, cut at its first
-- quote when anything long or multi-line follows. Files, rules, approvals and flags are left alone.
WITH "lines" AS (
  SELECT "id", "target",
    regexp_replace(split_part("target", E'\n', 1), $re$<<(-?)\s*\\?(['"]?)([A-Za-z_]\w*)\2$re$, '<<\1\3', 'g') AS "line",
    length("target") - length(replace("target", E'\n', '')) AS "more"
  FROM "events"
  WHERE "tool_name" = 'Bash' AND "target" IS NOT NULL
), "quotes" AS (
  SELECT *, length(substring("line" from $re$^[^'"`]*$re$)) AS "quote" FROM "lines"
), "cut" AS (
  SELECT "id", "more",
    CASE WHEN "quote" < length("line") AND ("more" > 0 OR length("line") - "quote" > 120)
      THEN left("line", "quote") || '[text hidden]' ELSE "line" END AS "line"
  FROM "quotes"
), "written" AS (
  SELECT "id", "more",
    regexp_replace(
      regexp_replace(
        CASE WHEN "line" ~ '[>|]' THEN regexp_replace("line", '\m(echo|printf)\M.*$', '\1 [text hidden]') ELSE "line" END,
        '<<<.*$', '<<< [text hidden]'),
      '(^|\s)#.{121,}$', '\1# [text hidden]') AS "line"
  FROM "cut"
), "homes" AS (
  SELECT "id", "more",
    regexp_replace(
      regexp_replace(
        regexp_replace("line", $re$(["'])/(?:Users|home)/[^/"']+(?=[/"'])$re$, '\1~', 'g'),
        $re$(?<![\w.~-])/(?:Users|home)/(?:\\.|[^\s/"'`;|&<>()$\\:,])+$re$, '~', 'g'),
      $re$(?<![\w-])-(Users|home)-[^-\s/"']+(?=[-/])$re$, '-\1-~', 'g') AS "line"
  FROM "written"
), "done" AS (
  SELECT "id",
    "line" || CASE WHEN "more" = 0 THEN '' WHEN "more" = 1 THEN E'\n[1 line hidden]' ELSE E'\n[' || "more" || ' lines hidden]' END AS "command",
    regexp_replace("line", $re$^\s*cd\s+[^\s;&|"']+\s*(?:&&|;)\s*(?=\S)$re$, '')
      || CASE WHEN "more" = 0 THEN '' WHEN "more" = 1 THEN ' [1 line hidden]' ELSE ' [' || "more" || ' lines hidden]' END AS "short"
  FROM "homes"
)
UPDATE "events" SET
  "target" = "done"."command",
  "summary" = left('bash ' || regexp_replace("done"."short", '\s+', ' ', 'g'), 160)
    || CASE WHEN "events"."type" = 'PostToolUseFailure' THEN ' · failed' ELSE '' END,
  "payload_redacted" = CASE WHEN "events"."payload_redacted" #> '{input,command}' IS NULL THEN "events"."payload_redacted"
    ELSE jsonb_set("events"."payload_redacted", '{input,command}', to_jsonb("done"."command")) END
FROM "done" WHERE "events"."id" = "done"."id";
--> statement-breakpoint
-- Home folders in what the agent said a command does, and in the first line of its errors.
UPDATE "events" SET "payload_redacted" = jsonb_set("payload_redacted", '{input,description}',
  to_jsonb(regexp_replace("payload_redacted" #>> '{input,description}', $re$(?<![\w.~-])/(?:Users|home)/[^\s/"'`;|&<>()$:,]+$re$, '~', 'g')))
WHERE "tool_name" = 'Bash' AND "payload_redacted" #>> '{input,description}' ~ '/(Users|home)/';
--> statement-breakpoint
UPDATE "events" SET "payload_redacted" = jsonb_set("payload_redacted", '{error}',
  to_jsonb(regexp_replace("payload_redacted" ->> 'error', $re$(?<![\w.~-])/(?:Users|home)/[^\s/"'`;|&<>()$:,]+$re$, '~', 'g')))
WHERE "payload_redacted" ->> 'error' ~ '/(Users|home)/';
