import { useState } from 'react';
import report from '../../../docs/evidence/k3s-rollback.json';
import './drills.css';

const repo = 'https://github.com/DevDooly/devdooly-platform-lab';
const steps = [
  [
    '기준 A 배포',
    'Jenkins에서 기동을 확인한 JAR로 이미지를 만들고, Argo CD가 Git에 기록한 이미지 지문으로 첫 Pod를 배포했습니다.',
  ],
  [
    '새 버전 B',
    '새 이미지로 Pod를 교체했습니다. 같은 볼륨을 연결해 기존 작업의 처리 시각과 파일 지문을 다시 대조했습니다.',
  ],
  [
    '준비 검사 실패',
    'B의 준비 검사 포트를 닫힌 포트로 바꿨습니다. Git과 배포 설정은 일치했지만 요청을 받을 수 있는 Pod가 사라졌습니다.',
  ],
  [
    '기준 A 복귀',
    'Git에서 두 변경을 되돌렸습니다. 새 Pod의 이미지와 JAR이 처음의 A와 일치했고, 세 작업의 판정과 처리 시각이 그대로였습니다.',
  ],
];
const seconds = (ms: number) => (ms / 1000).toFixed(3) + '초';

export default function Delivery() {
  const [selected, setSelected] = useState(3);
  const stage = report.stages[selected];
  const release = report.releases[stage.release as keyof typeof report.releases];
  return (
    <section className="panel rehearsal" aria-labelledby="delivery-title">
      <div className="panel-top">
        <h2 id="delivery-title">K3s 배포와 롤백</h2>
        <small>격리 실험 기록 · {report.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        Argo CD가 Git을 동기화한 뒤에도 서비스가 멈출 수 있습니다. 각 단계를 선택해 당시의 상태와 실제
        이미지를 확인하세요.
      </p>
      <div className="drill-steps" role="group" aria-label="배포 단계">
        {report.stages.map((item, index) => (
          <button
            key={item.step}
            type="button"
            aria-pressed={selected === index}
            aria-controls="deployment-detail"
            onClick={() => setSelected(index)}
            data-incident={item.readyEndpoints === 0}
          >
            <span>
              {'0' + (index + 1)} · {item.health}
            </span>
            <strong>{steps[index][0]}</strong>
            <small>준비된 엔드포인트 {item.readyEndpoints}개</small>
          </button>
        ))}
      </div>
      <div id="deployment-detail" aria-live="polite">
        <p>{steps[selected][1]}</p>
        <dl className="drill-facts">
          <div>
            <dt>동기화 / 상태</dt>
            <dd>
              {stage.sync} / {stage.health}
            </dd>
          </div>
          <div>
            <dt>상태 확인까지</dt>
            <dd>{seconds(stage.elapsedMs)}</dd>
          </div>
          <div>
            <dt>앱 소스</dt>
            <dd>
              <a href={repo + '/tree/' + release.source}>{release.source.slice(0, 10)}</a>
            </dd>
          </div>
          <div>
            <dt>이미지 지문 앞 12자</dt>
            <dd>{release.imageDigest.slice(7, 19)}</dd>
          </div>
        </dl>
      </div>
      <p>
        Pod {report.distinctPods}개가 같은 볼륨을 이어 썼습니다. 정상 단계마다 판정{' '}
        {report.events.toLocaleString('ko-KR')}건과 파일 {report.files}개를 대조했습니다. 단계별 시간은 동기화
        요청 후 상태를 확인할 때까지입니다.
      </p>
      <p>
        실제 서비스 요청에서 첫 실패를 감지한 뒤 A의 응답을 받기까지{' '}
        {seconds(report.serviceProbe.firstFailureToRestoredResponseMs)}가 걸렸습니다. 장애를 감지하고 Git
        변경을 되돌리는 시간도 포함됩니다.
      </p>
      <p className="drill-links">
        <a href={repo + '/actions/runs/' + report.workflowRun}>실행 로그</a>
        <a href={repo + '/blob/main/rebuild/docs/evidence/k3s-rollback.json'}>실측 JSON</a>
        <a href={repo + '/blob/main/rebuild/docs/DELIVERY.md'}>복귀 절차</a>
      </p>
    </section>
  );
}
