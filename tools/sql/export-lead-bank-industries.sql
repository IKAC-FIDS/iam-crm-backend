\set ON_ERROR_STOP on
-- Read-only catalogue export; no company or contact data.
COPY (
  SELECT id, name, description FROM industries ORDER BY name, id
) TO STDOUT WITH (FORMAT CSV, HEADER TRUE, ENCODING 'UTF8');
