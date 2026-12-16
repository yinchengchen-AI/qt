BEGIN;

WITH role_perms AS (
  SELECT r."id", elem, ordinality
  FROM "Role" r
  CROSS JOIN LATERAL jsonb_array_elements(r."permissions") WITH ORDINALITY AS e(elem, ordinality)
  WHERE r."code" = 'ADMIN'
    AND r."isSystem" = true
    AND jsonb_typeof(r."permissions") = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(r."permissions") permission
      WHERE permission->>'resource' = 'OPERATION_LOG'
        AND jsonb_typeof(permission->'actions') = 'array'
        AND NOT (permission->'actions' ? 'EXPORT')
    )
), updated AS (
  SELECT
    "id",
    jsonb_agg(
      CASE
        WHEN elem->>'resource' = 'OPERATION_LOG'
          THEN jsonb_set(elem, '{actions}', (elem->'actions') || '"EXPORT"'::jsonb)
        ELSE elem
      END
      ORDER BY ordinality
    ) AS permissions
  FROM role_perms
  GROUP BY "id"
)
UPDATE "Role" r
SET "permissions" = updated.permissions,
    "updatedAt" = NOW()
FROM updated
WHERE r."id" = updated."id";

COMMIT;
