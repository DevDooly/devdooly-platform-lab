import { useId, useState } from 'react';
import { notes, original, stops } from './evidence.ts';
import Practice from './Practice.tsx';
import Measurements from './Measurements.tsx';
import './guide.css';
import './practice.css';

const experiments = {
  'kafka-redelivery': 'Kafka 재전달 실험',
  'result-export': 'MariaDB·S3 저장 실험',
  'export-integrity-runtime': '손상 파일 복구 실험',
};

function Recovery() {
  const group = useId();
  const [selected, select] = useState(2);
  const stop = stops[selected] ?? stops[2];
  return (
    <section className="guide-panel">
      <h3>작업이 멈추면 무엇이 남을까?</h3>
      <p>
        메시지 재전달과 파일 복구는 각각 격리 환경에서 실험했습니다. 단계별로 센서 입력 12건이 어떻게
        복구됐는지 살펴보세요.
      </p>
      <fieldset>
        <legend>중단 시점 선택</legend>
        {stops.map((item, i) => (
          <label key={item.label}>
            <input type="radio" name={group} checked={selected === i} onChange={() => select(i)} />
            <span>
              <b>0{i + 1}</b> {item.label}
            </span>
          </label>
        ))}
      </fieldset>
      <div aria-live="polite" aria-atomic="true">
        <dl>
          <div>
            <dt>중단 직후</dt>
            <dd>{stop.state}</dd>
          </div>
          <div>
            <dt>다시 시작하면</dt>
            <dd>{stop.restart}</dd>
          </div>
        </dl>
        <div className="guide-result">
          <strong>{stop.result}</strong>
          <a href={original + 'docs/evidence/' + stop.link + '/README.md'}>{experiments[stop.link]} ↗</a>
        </div>
      </div>
    </section>
  );
}

export default function Guide() {
  return (
    <div className="guide">
      <Practice />
      <Measurements />
      <section className="guide-panel">
        <h3>합성 센서 입력에서 화면까지</h3>
        <ol>
          <li>
            <b>01 · Java 21</b>입력 구조, 이벤트 ID 중복, 시각 형식, 측정값 범위, 센서별 시간 순서를 차례로
            검사합니다.
          </li>
          <li>
            <b>02 · Spring Boot</b>JDBC로 판정을 H2에 저장합니다. 로컬의 결과 파일과 실패 파일을 다시 읽고
            저장 완료를 기록합니다.
          </li>
          <li>
            <b>03 · Astro + React</b>조회 API로 기준 데이터와 교정 결과를 읽어 순번별로 비교합니다. 같은 ID가
            반복돼도 각 행을 남깁니다.
          </li>
        </ol>
        <p>
          Flyway가 스키마를 관리합니다. 통합 모드에서는 MariaDB·Kafka·Garage S3를 연결하고, 상시 워커가 작업을
          이어받는 실험도 할 수 있습니다.
        </p>
      </section>
      <div className="guide-origin">
        <div>
          <h3>원본 프로젝트의 검증 기록</h3>
          <p>
            아래는 원본에서 확인한 결과입니다. 새 구현의 배포와 복구는 플랫폼 화면, 판정과 파일 병합은 분석
            화면에서 확인할 수 있습니다.
          </p>
        </div>
        <a href={original + 'README.md'}>원본 c754035 ↗</a>
      </div>
      <Recovery />
      <div className="guide-notes">
        {notes.map((note) => (
          <article className="guide-panel" key={note.stack}>
            <b>{note.stack}</b>
            <h3>{note.question}</h3>
            <p>{note.answer}</p>
            <a href={original + note.path}>{note.link} ↗</a>
          </article>
        ))}
      </div>
    </div>
  );
}
