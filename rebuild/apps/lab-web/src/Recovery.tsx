import report from '../../../docs/evidence/worker-recovery.json';

const names: Record<string, string> = {
  BEFORE_DB_COMMIT: 'DB 커밋 직전',
  AFTER_DB_COMMIT: 'DB 커밋 직후',
  BETWEEN_FILES: '결과 파일 저장 직후',
};
const base = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild/';

export default function Recovery() {
  const latest = report.cases.at(-1)!.recovered;
  const count = report.cases.reduce((total, run) => total + run.recovered.rows, 0);
  const passed = report.cases.filter(
    (run) =>
      run.forcedExit &&
      run.standbyReadyBeforeSubmit &&
      run.sameStandbyPromoted &&
      run.lockOwnerChanged &&
      run.recovered.generation === run.originalGeneration + 1 &&
      run.recovered.admission === 'RELEASED' &&
      run.recovered.dispatch === 'COMMITTED' &&
      run.recovered.exportStatus === 'EXPORTED' &&
      run.recovered.kafka.lag === 0,
  ).length;
  return (
    <>
      <p>
        로컬 Docker 실험 · {report.evidenceRecordedAt.slice(0, 10)} UTC 기록입니다. 실시간 워커에는 연결하지
        않습니다.
      </p>
      <dl className="worker-stats">
        <div>
          <dt>대기 워커 자동 인계</dt>
          <dd>
            {passed} / {report.cases.length}회
          </dd>
          <small>처리 중인 JVM 강제 종료</small>
        </div>
        <div>
          <dt>복구 후 판정</dt>
          <dd>{count.toLocaleString('ko-KR')}건</dd>
          <small>Garage 파일 {latest.verifiedObjects}개 대조</small>
        </div>
        <div>
          <dt>마지막 Kafka lag</dt>
          <dd>{latest.kafka.lag}건</dd>
          <small>
            커밋 위치 {latest.kafka.committed} · 로그 끝 {latest.kafka.end}
          </small>
        </div>
      </dl>
      <table aria-label="워커 강제 종료 전후 대조">
        <thead>
          <tr>
            <th>강제 종료 지점</th>
            <th>워커 세대</th>
            <th>DB 판정 수</th>
            <th>Kafka 커밋 위치</th>
          </tr>
        </thead>
        <tbody>
          {report.cases.map(({ barrier, originalGeneration, interrupted, recovered }) => (
            <tr key={barrier}>
              <th scope="row">{names[barrier]}</th>
              <td data-label="워커 세대">
                {originalGeneration} → {recovered.generation}
              </td>
              <td data-label="DB 판정 수">
                {interrupted.rows} → {recovered.rows}
              </td>
              <td data-label="커밋 위치">
                {interrupted.kafka.committed ?? '없음'} → {recovered.kafka.committed}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        세 번째 중단 때 Kafka lag는 이미 0이었지만 실패 파일이 아직 없었습니다. 대기 워커가 결과 파일을
        확인하고 누락된 파일을 만든 뒤 슬롯을 해제했습니다.
      </p>
      <p>
        <a href={base + 'docs/evidence/worker-recovery.json'}>실측 JSON</a> ·{' '}
        <a href={base + 'tests/integration/README.md'}>시험 재현 방법</a>
      </p>
    </>
  );
}
