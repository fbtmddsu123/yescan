# 옌스캔 (YenScan) — 일본 바코드 한국 가격비교 PWA

일본 상품 바코드(JAN / EAN-13 / EAN-8)를 스캔해 **일본 상품 정보 · 실시간 엔화 환산가 · 한국(쿠팡 · KREAM 크림 · 네이버쇼핑) 가격 비교 · 쿠팡 파트너스 공유 카드**를 한 번에 처리하는 모바일 퍼스트 PWA입니다. GitHub Pages에서 정적 파일만으로 동작하며 별도 서버가 필요 없습니다.

> 이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.

## 주요 기능

- **실시간 카메라 바코드 스캔** — `html5-qrcode`(unpkg CDN)로 후면 카메라에서 EAN-13 / EAN-8 / UPC-A / CODE128 인식. 라벨로 후면 카메라를 우선 선택(Android `camera2 0, facing back` 우선, 라벨이 없으면 `facingMode: { exact: "environment" }` → `environment` 폴백), 스캔 중 **카메라 전환** 버튼으로 렌즈/전면·후면 순환. 체크디지트 검증, 플래시·줌 지원(기기 지원 시), 카메라 권한 거부/미지원 안내.
- **수동 입력 + 샘플 4종** — 바코드 숫자 직접 입력, 인기 일본 상품 샘플(포키·로이즈 나마초코·이치란 라멘 컵·비오레 UV) 원탭 조회.
- **일본 상품 정보 조회** — Open Food Facts API v2 (`https://world.openfoodfacts.org/api/v2/product/{barcode}.json`) 실시간 조회.
  - DB에 없는 잡화·뷰티·피규어는 바코드 번호 그대로 **Google / Yahoo! JAPAN / 라쿠텐 / Amazon JP** 검색 버튼 + 확인한 상품명 붙여넣기.
  - 설정 탭에 **Yahoo! 쇼핑 Client ID**(localStorage)를 입력하면 Yahoo! 쇼핑 v3 API로 일본 판매가·상품명 조회(브라우저 CORS 차단 시 프록시 URL 입력 지원).
- **환율 & 차익 계산기** — `https://open.er-api.com/v6/latest/JPY` 무료 API로 오늘 JPY→KRW 환율 자동 로드(실패 시 기본값/저장값 폴백, 수동 수정 가능). 엔화 가격 × 면세 10% 토글 → 원화 환산가, 한국 판매가·기타 비용 입력 시 예상 차익·수익률 계산.
- **한국 가격 비교** — 확인된 상품명/검색어로 쿠팡 · KREAM(크림) · 네이버쇼핑 최저가 검색 버튼.
- **🔎 한국 웹·블로그 검색 결과 (v1.0.9)** — 바코드 조회나 사진 AI 스캔으로 상품명·품번이 잡히면 `/api/summary?mode=websearch`(Vercel Serverless)가 **NAVER API HUB**(`https://naverapihub.apigw.ntruss.com/search/v1/webkr`·`/blog`, `X-NCP-APIGW-API-KEY-ID`/`X-NCP-APIGW-API-KEY` 헤더)를 조회해 한국 웹문서·블로그 상위 5건(제목·링크·설명·블로그명·작성일)을 비교 탭 카드에 바로 띄웁니다. `<b>` 태그·엔티티·인코딩 깨짐과 검색어와 무관한 문서는 걸러 내고, 검색어를 고치고 Enter를 누르면 그 검색어로 다시 찾습니다.
  - **과다 사용 자동 차단**: 일일 글로벌 하드캡(네이버 3,000 · Gemini 1,500, 한국 시간 자정 리셋) 초과 시 외부 API 호출 없이 `429 daily_limit_reached`("오늘 검색 한도를 채워 자동 보호 모드로 전환했어요"), IP당 분당 10회·시간당 60회 레이트 리밋, Edge CDN 6시간 + 서버 인메모리 캐시 500건(6시간) + 기기 localStorage 캐시(6시간)로 중복 호출 차단. 한도는 Vercel 환경변수 `NAVER_DAILY_CAP`·`GEMINI_DAILY_CAP`으로 조정할 수 있습니다.
- **내 주변 일본 매장 찾기** — 비교 탭 아래쪽 카드에서 **돈키호테(ドン・キホーテ) · 드럭스토어·파마시(ドラッグストア マツモトキヨシ) · 면세점(免税店 Duty Free) · 편의점(コンビニ)** 버튼을 누르면 `navigator.geolocation`으로 현재 좌표를 받아 `https://www.google.com/maps/search/{검색어}/@{lat},{lng},15z`를 새 탭에서 엽니다. 위치 권한 거부·실패 시 좌표 없는 Google Maps 검색으로 폴백하고 안내 문구를 띄웁니다. 좌표는 서버로 전송하지 않고 브라우저에서 지도 링크를 만드는 데만 사용합니다.
- **쿠팡 파트너스 공유 카드** — 상품별 내 쿠팡 파트너스 간편링크(`https://link.coupang.com/...`) · 한국 판매가 · 메모를 붙여 보관함(localStorage)에 저장하고, `?p=...` 파라미터에 카드 데이터를 담은 **공유 링크**를 복사(Web Share API / 클립보드)할 수 있음.
  - 설정 탭에 **파트너스 프록시 API 엔드포인트** 입력칸이 있어, 최종 승인 후 API 키를 숨기는 프록시(`GET {URL}?q={검색어}` → `{"items":[{"title","price","image","link"}]}`)를 연결하면 실제 쿠팡 가격·수익 링크를 바로 불러옴.
- **두 가지 화면 모드** — 기본은 **고객 전용** 화면(설정 탭: 테마·환율·저장 데이터, 비교 탭: 한국 가격 비교 + 일본 상품 정보 링크 + Yahoo! JAPAN 검색). `?admin=1`로 접속하면 **내 전용** 화면(Yahoo! 쇼핑 API·파트너스 프록시 설정, 쿠팡 파트너스 공유 카드, Yahoo! 쇼핑 가격 조회)이 열리고 브라우저(localStorage `yenscan.admin=1`)에 유지됨. `?admin=0`은 해제. `?p=...` 공유 카드(`#sharedView`)는 두 모드 모두에서 표시됨.
- **PWA** — `manifest.json`(standalone, `start_url: "./"`, `scope: "./"`, PNG 192/512 + maskable 아이콘, 스크린샷, 바로가기), `sw.js` Service Worker 오프라인 캐시, 홈 화면 설치.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 셸(5개 탭: 스캔·비교·계산·보관함·설정) |
| `style.css` | 다크 네이비 + 코랄/옐로우 테마(라이트 모드 자동/수동), safe-area 대응 |
| `app.js` | 스캔·조회·환율·계산·공유 카드·보관함·설정 로직 |
| `manifest.json` | PWA 매니페스트 |
| `sw.js` | Service Worker (앱 셸 프리캐시 + stale-while-revalidate) |
| `icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `icon-180.png` | 앱 아이콘 |
| `screenshots/` | 매니페스트용 스크린샷(1080×1920) |
| `.well-known/assetlinks.json` | Google Play TWA Digital Asset Links **템플릿** |
| `_config.yml` | GitHub Pages가 `.well-known` 폴더를 서빙하도록 `include` 설정 |

## Google Play 스토어 (TWA / PWABuilder) 제출 메모

1. [PWABuilder](https://www.pwabuilder.com/)에 배포 주소 `https://<계정>.github.io/yescan/`를 넣으면 매니페스트·Service Worker·아이콘 검사를 통과하고 Android 패키지(TWA)를 생성할 수 있습니다.
2. PWABuilder가 알려 주는 **패키지 이름(package_name)** 과 **Play 앱 서명 키 SHA-256 지문**을 `.well-known/assetlinks.json`의 `REPLACE_...` 자리표시자에 넣습니다.
3. **중요 — 프로젝트 페이지와 assetlinks 위치**: GitHub Pages 프로젝트 페이지(`https://<계정>.github.io/yescan/`)의 TWA는 Digital Asset Links를 **도메인 루트** `https://<계정>.github.io/.well-known/assetlinks.json` 에서 찾습니다. 프로젝트 저장소 안의 `yescan/.well-known/assetlinks.json`은 루트로 서빙되지 않으므로, 제출 시에는 별도의 `<계정>.github.io` 저장소(사용자 사이트) 루트에 `.well-known/assetlinks.json`을 두거나 커스텀 도메인을 연결해 도메인 루트에서 서빙되게 하세요. (같은 파일을 복사하면 됩니다.)
4. 앱 아이콘·테마 색(`#0b1220`), `display: standalone`은 이미 매니페스트에 포함되어 있습니다.

## 데이터·개인정보

- 보관함·설정·환율·최근 상품은 모두 브라우저 `localStorage`에만 저장되며 외부 서버로 전송되지 않습니다.
- '내 주변 일본 매장 찾기'의 현재 위치 좌표는 서버로 전송하지 않고, 브라우저에서 Google 지도 링크를 여는 데만 사용합니다(새 탭으로 Google 지도를 열 때 해당 좌표가 Google에 전달됩니다).
- 외부 요청은 상품 조회 시 Open Food Facts, 환율 조회 시 open.er-api.com, 사용자가 설정한 경우에만 Yahoo! JAPAN API / 사용자 지정 프록시로만 나갑니다.
- 공유 링크(`?p=...`)에는 공유자가 입력한 상품명·가격·파트너스 링크·메모만 base64url로 담깁니다.
