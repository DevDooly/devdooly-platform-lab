-- Spark reads only synthetic inputs. Keep invalid structures out of the attempted-ID window.
WITH parsed AS (
  SELECT *,
    event_id IS NOT NULL AND trim(event_id) <> '' AND
    sensor_id IS NOT NULL AND trim(sensor_id) <> '' AND
    reading IS NOT NULL AND NOT isnan(reading) AND abs(reading) <> double('Infinity') AS valid,
    try_cast(event_time AS timestamp) AS ts
  FROM readings
), attempts AS (
  SELECT *,
    count_if(valid) OVER (
      PARTITION BY run_id, event_id ORDER BY seq ROWS UNBOUNDED PRECEDING
    ) AS attempt
  FROM parsed
), checked AS (
  SELECT *, CASE
    WHEN NOT valid THEN 'INVALID_INPUT'
    WHEN attempt > 1 THEN 'DUPLICATE_EVENT_ID'
    WHEN ts IS NULL THEN 'INVALID_TIMESTAMP'
    WHEN reading NOT BETWEEN 0 AND 100 THEN 'OUT_OF_RANGE'
  END AS rejection
  FROM attempts
), watermarks AS (
  -- An out-of-order event cannot advance the running maximum.
  SELECT *, max(CASE WHEN rejection IS NULL THEN ts END) OVER (
    PARTITION BY run_id, sensor_id ORDER BY seq
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ) AS latest
  FROM checked
), decisions AS (
  SELECT *, coalesce(rejection, CASE WHEN ts < latest THEN 'OUT_OF_ORDER' ELSE 'ACCEPTED' END) AS reason
  FROM watermarks
)
SELECT run_id, seq, event_id, sensor_id, event_time, reading,
  CASE reason
    WHEN 'ACCEPTED' THEN 'SUCCESS'
    WHEN 'DUPLICATE_EVENT_ID' THEN 'DUPLICATE'
    ELSE 'FAILED'
  END AS status, reason
FROM decisions
