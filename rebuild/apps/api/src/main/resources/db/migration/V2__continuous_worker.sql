CREATE TABLE lab_work (
    run_id VARCHAR(64) PRIMARY KEY,
    submitted_at BIGINT NOT NULL,
    admission VARCHAR(12) NOT NULL,
    dispatch_status VARCHAR(12) NOT NULL,
    export_status VARCHAR(12) NOT NULL,
    slot_no SMALLINT UNIQUE,
    CONSTRAINT work_run FOREIGN KEY (run_id) REFERENCES lab_run(id),
    CONSTRAINT single_slot CHECK (
        (admission='ACTIVE' AND slot_no IS NOT NULL AND slot_no=1)
        OR (admission IN ('QUEUED','RELEASED') AND slot_no IS NULL)
    ),
    CONSTRAINT work_states CHECK (
        (admission IN ('QUEUED','ACTIVE') AND dispatch_status='PENDING' AND export_status='WAITING')
        OR (admission='ACTIVE' AND dispatch_status IN ('PENDING','COMMITTED') AND export_status='PENDING')
        OR (admission='RELEASED' AND dispatch_status='COMMITTED' AND export_status='EXPORTED')
    )
);
CREATE INDEX work_order ON lab_work(admission, submitted_at, run_id);

CREATE TABLE lab_worker (
    singleton SMALLINT PRIMARY KEY CHECK (singleton=1),
    runtime_mode VARCHAR(6) CHECK (runtime_mode IN ('BATCH','WORKER')),
    generation BIGINT NOT NULL,
    worker_state VARCHAR(12) NOT NULL,
    stage VARCHAR(12) NOT NULL,
    heartbeat_at BIGINT,
    kafka_lag BIGINT,
    lag_observed_at BIGINT
);
INSERT INTO lab_worker(singleton,generation,worker_state,stage) VALUES (1,0,'WAITING','IDLE');
-- Runs created before the queue migration belong to the batch pipeline.
UPDATE lab_worker SET runtime_mode='BATCH' WHERE EXISTS (SELECT 1 FROM lab_run);
