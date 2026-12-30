import baseline from '../../../docs/evidence/kafka-ha-baseline.json';
import './drills.css';
import './kafka.css';

export const repo = 'https://github.com/DevDooly/devdooly-platform-lab/blob/main/rebuild';

type Partition = Pick<typeof baseline.stage.data, 'leader' | 'replicas' | 'isr' | 'minIsr'>;
export type Cluster = {
  brokers: number[];
  voters: number[];
  controller: number;
  data: Partition;
  offsets: Partition;
  position?: typeof baseline.stage.position;
};

export function ClusterView({ state }: { state: Cluster }) {
  const { brokers, data, offsets, position, controller, voters } = state;
  const topics = [
    ['작업', data],
    ['소비 위치', offsets],
  ] as const;
  return (
    <>
      <div className="ha-summary">
        <strong>
          브로커 {brokers.length} / {data.replicas.length}대
        </strong>
        <span>
          KRaft 컨트롤러 {voters.length}대 · 리더 {controller}
        </span>
      </div>
      <table className="ha-nodes" aria-label="토픽별 리더와 복제본">
        <thead>
          <tr>
            <th scope="col">토픽</th>
            {data.replicas.map((id) => (
              <th key={id} scope="col" data-offline={!brokers.includes(id)}>
                브로커 {id}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {topics.map(([name, topic]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {data.replicas.map((id) => (
                <td key={id} data-leader={id === topic.leader} data-offline={!brokers.includes(id)}>
                  {!brokers.includes(id)
                    ? '중단'
                    : !topic.isr.includes(id)
                      ? '동기화 중'
                      : id === topic.leader
                        ? '리더'
                        : '팔로워'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="drill-facts">
        <div>
          <dt>작업 ISR</dt>
          <dd>
            {data.isr.length} / {data.replicas.length}
          </dd>
        </div>
        <div>
          <dt>소비 위치 ISR</dt>
          <dd>
            {offsets.isr.length} / {offsets.replicas.length}
          </dd>
        </div>
        <div>
          <dt>쓰기 최소 조건</dt>
          <dd>각 {data.minIsr}개</dd>
        </div>
        <div>
          <dt>커밋 / 로그 끝</dt>
          <dd>{position ? position.committed + ' / ' + position.end : '미측정'}</dd>
        </div>
      </dl>
    </>
  );
}

export default function KafkaCluster() {
  return (
    <section className="panel rehearsal kafka-ha" aria-labelledby="ha-title">
      <div className="panel-top">
        <h2 id="ha-title">Kafka 복제 상태</h2>
        <small>단일 호스트 · {baseline.recordedAt.slice(0, 10)} UTC</small>
      </div>
      <p>
        ISR은 리더와 동기화된 복제본입니다. 워커의 작업과 소비 위치를 각각 세 곳에 저장합니다. 두 토픽 모두
        쓰기를 승인하려면 동기화된 복제본이 최소 두 개 필요합니다.
      </p>
      <ClusterView state={baseline.stage} />
      <p>
        메시지 {baseline.records}건을 다시 읽고 판정 {baseline.events.toLocaleString('ko-KR')}건과 파일{' '}
        {baseline.verifiedObjects}개를 확인했습니다. 워커가 처리할 메시지는 {baseline.stage.position.lag}건
        남았습니다.
      </p>
      <p className="drill-links">
        <a href={repo + '/tests/integration/ha/README.md'}>직접 실행하기</a>
        <a href={repo + '/docs/evidence/kafka-ha-baseline.json'}>기준 실행 원본</a>
      </p>
    </section>
  );
}
