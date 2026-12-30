CREATE TABLE lab_run (
    id VARCHAR(64) PRIMARY KEY,
    source_hash CHAR(64) NOT NULL,
    started_at BIGINT NOT NULL,
    completed_at BIGINT,
    exported_at BIGINT,
    result_hash CHAR(64),
    failures_hash CHAR(64),
    CONSTRAINT export_requires_processing CHECK (
      (exported_at IS NULL AND result_hash IS NULL AND failures_hash IS NULL)
      OR (exported_at IS NOT NULL AND completed_at IS NOT NULL AND result_hash IS NOT NULL AND failures_hash IS NOT NULL)
    )
);

CREATE TABLE lab_event (
    run_id VARCHAR(64) NOT NULL,
    seq_no INTEGER NOT NULL,
    event_id VARCHAR(64),
    sensor_id VARCHAR(64),
    event_time VARCHAR(64),
    reading_value DOUBLE,
    verdict VARCHAR(16) NOT NULL,
    reason VARCHAR(32) NOT NULL,
    PRIMARY KEY (run_id, seq_no),
    CONSTRAINT event_belongs_to_run FOREIGN KEY (run_id) REFERENCES lab_run(id),
    CONSTRAINT valid_verdict CHECK (verdict IN ('SUCCESS','FAILED','DUPLICATE'))
);
