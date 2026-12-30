"""One read client with three static destinations, no Kubernetes control-plane dependency."""
import threading
import time
from audit import get
from cluster import elapsed
from machine import NODES, check


class Reader:
    def __init__(self, target, ids):
        self.target = target
        self.required = set(ids)
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.samples = []

    def start(self, started):
        self.started = started
        self.thread.start()

    def run(self):
        # First attempt goes to the failed guest. Rotate on any error, retain a healthy origin.
        i = self.target
        while not self.stop.is_set():
            then = time.monotonic()
            attempts = 0
            origin = None
            while time.monotonic() - then < 12:
                attempts += 1
                try:
                    jobs = get(i, 'jobs/observation', 1.2)
                    complete = {x['id'] for x in jobs['items'] if x['exportedAt']}
                    if jobs['mode'] == 'integration' and self.required.issubset(complete):
                        origin = i
                        break
                except (RuntimeError, ValueError, KeyError):
                    pass
                i = i % len(NODES) + 1
                time.sleep(.1)
            self.samples.append((elapsed(self.started), origin, attempts, elapsed(then)))
            self.stop.wait(.7)

    def close(self):
        self.stop.set()
        self.thread.join(16)
        check(not self.thread.is_alive(), 'Client did not exit')

    def report(self, unknown, held):
        served = [t for t, i, _, _ in self.samples if i is not None]
        check(served and served[-1] > unknown and len(served) >= 3, 'Insufficient reads')
        check(all(i != self.target for _, i, _, _ in self.samples), 'Dead API replied')
        check(self.samples[0][2] > 1, 'Expected a failed attempt to the stopped guest')
        return {'successful': len(served), 'failed': len(self.samples) - len(served),
                'failedAttempts': sum(row[2] for row in self.samples) - len(served),
                'firstSuccessMs': served[0], 'lastSuccessMs': served[-1],
                'longestRequestMs': max(row[3] for row in self.samples),
                'maxGapMs': max(b - a for a, b in zip([0] + served, served + [held]))}
