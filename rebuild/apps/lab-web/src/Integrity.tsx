import './integrity.css';

type Audit = {
  events: number;
  records: number;
  integrity: {
    jobs: number;
    uniqueSequences: number;
    uniqueSuccessIds: number;
    success: number;
    failed: number;
    duplicateInputs: number;
  };
};
const fmt = (value: number) => value.toLocaleString('ko-KR');

export default function Integrity({ proof, label = '이 단계까지' }: { proof: Audit; label?: string }) {
  const { records, events, integrity: i } = proof;
  const expected = records * 20_000;
  const counts = [
    ['누락된 순번', expected - i.uniqueSequences],
    ['중복 저장된 판정', events - i.uniqueSequences],
    ['중복 성공 처리', i.success - i.uniqueSuccessIds],
  ] as const;
  return (
    <div className="integrity">
      <div className="integrity-total">
        <strong>
          {label} · 판정 {fmt(events)}건
        </strong>
        <span>작업 {records}개 × 입력 20,000건</span>
      </div>
      <ul aria-label="입력 순번과 성공 이벤트 ID 대조">
        {counts.map(([name, n]) => (
          <li key={name} data-error={n !== 0}>
            {name} <b>{fmt(n)}건</b>
          </li>
        ))}
      </ul>
      <p>
        성공 {fmt(i.success)}건 · 검증 실패 {fmt(i.failed)}건 · 입력 중복 {fmt(i.duplicateInputs)}건
      </p>
      <small>
        같은 작업 안에서 입력 순번마다 판정이 하나인지, 같은 이벤트 ID가 두 번 성공했는지 확인했습니다. 입력
        중복은 실험용으로 다시 보낸 이벤트입니다.
      </small>
    </div>
  );
}
