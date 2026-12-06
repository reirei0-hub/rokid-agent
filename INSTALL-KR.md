# 설치 (AIUI Studio Global)
1. Chrome → AIUI Studio Global → New Agent ▾ → Import from local folder → `hermes-bot` 폴더
2. Build & Review → AIX Packaging → Package AIX → 좌측 사이드바가 Synced로 바뀔 때까지 대기
3. 글라스: Settings → Developer → AIUI → Update glasses resources
   - 성공 토스트가 안 보여도 설치되는 경우가 있음(GitHub issue #74 실측). 글라스 앱 하단 버전이 `0.9.3`이면 성공
4. "하이 로키드, 오픈 허밍스 봇" → 바로 듣기 모드로 들어갑니다 (QR 불필요 — URL·글라스 전용 토큰 내장)

⚠ 이 패키지에는 로키드 전용 토큰이 들어 있습니다(진짜 Hermes 키 아님 — 릴레이 서버가 교환).
   토큰 유출 시에도 테일네트 내부에서만 유효하지만, ~\.hermes\secrets\glass_token.txt 로 교체 방법은 기록.
