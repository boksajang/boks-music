# Boks Music by @boksajang

프로젝트 단위로 AI 음악을 만들고 관리하는 Electron 데스크톱 앱입니다.

## 요구 사항

| 항목 | 내용 |
|---|---|
| 운영체제 | Windows 10/11 (NVIDIA GPU 필요) · macOS Apple Silicon (Metal) |
| Node.js | 22.12 이상 |
| 메모리 | RAM 16GB 이상, 음악 모델 구성에 따라 NVIDIA VRAM 6GB 이상 |
| 디스크 | 음악 엔진 구성에 따라 48~69GB 이상 여유 공간 |
| AI 에이전트(선택) | 구독 계정으로 로그인한 Claude Code CLI 또는 Codex CLI |

## 실행

```powershell
npm ci
npm start
```

개발자 모드(Vite 개발 서버 + Electron)로 실행됩니다.
## 설치 구조

엔진과 모델은 저장소에 포함되지 않습니다. 앱의 **환경설정**에서 사용할 음악 엔진(**YuE2** 또는 **ACE Music V1 Flash**)을 먼저 고르면 PC 사양(GPU·VRAM·RAM·디스크)에 맞는 추천 구성을 보여 주고, **자동 설치**로 필요한 실행 엔진·Stem·FFmpeg·Python 환경을 함께 설치합니다. YuE2는 모델 콤보박스에서 구성을 직접 고를 수도 있습니다. Cover는 두 엔진 모두 지원하며, ACE Music은 Windows · NVIDIA GPU에서만 쓸 수 있습니다. 두 엔진을 모두 설치하면 `사용할 엔진`에서 음악 생성과 Cover를 각각 바꿔 쓸 수 있습니다. 내려받는 파일은 모두 크기와 SHA-256이 고정된 사전 빌드본이며, 설치할 수 없는 구성은 이유와 함께 표시합니다.

| 경로 | 내용 |
|---|---|
| `engine-packages/ace/` | ACE Music 실행 프로그램과 Python 환경(경로 길이 제한 때문에 짧은 폴더 이름 사용) |
| `engine-packages/runtimes/` | 실행 엔진: yue2.cpp, Stem 분리 Python 환경(FFmpeg 포함), 가사 정렬, stable-diffusion.cpp |
| `engine-packages/gguf/` | YuE2 음악 모델·VAE, SheetSage2 Cover 분석 모델 |
| `engine-packages/models/` | ACE Music 모델, 가사 정렬 모델, 로컬 이미지 모델 |
| `engine-packages/stems/` | BS-RoFormer 분리 모델 |
| `engine-packages/tools/` | yt-dlp |
| `engine-packages/downloads/`, `cache/` | 내려받기 임시 파일과 엔진 캐시 |
| `app-data/` | 앱 데이터: `library.json`(목록·설정·작업 상태)과 백업, `logs/`, 영상 작업 폴더, 보컬·파형 캐시, Chromium 프로필, 임시 파일(`tmp/`) |
| `app-data/projects/`(기본 Project 저장 위치, 환경설정에서 변경) | 생성·가져온 음원, Stem, 앨범아트 |

개발자 모드는 앱 데이터를 모두 프로젝트 폴더의 `app-data/`에 두고 `%APPDATA%` 같은 전역 위치에는 저장하지 않습니다(`app-data/`는 저장소에 포함되지 않음). 영상 파일은 영상 만들기 창에서 고른 폴더에 저장됩니다.

## 음악 모델 구성

| 구성 | NVIDIA VRAM 기준 | 여유 공간 기준 |
|---|---:|---:|
| YuE2 3B · BF16 | 12GB 이상 | 52GB 이상 |
| YuE2 3B · Q8_0 | 8GB 이상 | 49GB 이상 |
| YuE2 3B · Q6_K | 7GB 이상 | 48GB 이상 |
| YuE2 3B · Q5_K_M | 6GB 이상 | 48GB 이상 |
| ACE Music V1 Flash | 8GB 이상 (Compute 7.5 이상) | 69GB 이상 |

ACE Music은 엔진 폴더 경로가 75자 이하여야 합니다(Windows 경로 길이 제한). 앱 폴더를 너무 깊은 곳에 두면 설치 화면이 이유와 함께 알려 줍니다.

## 사용 엔진과 모델

| 역할 | Windows | macOS Apple Silicon |
|---|---|---|
| 음악 생성 · Instrumental | yue2.cpp (CUDA, [YuE2-Studio](https://github.com/timoncool/YuE2-Studio) 배포본) + YuE2 3B GGUF · VAE | [audio.cpp](https://github.com/0xShug0/audio.cpp) (Metal) + YuE2 3B GGUF · VAE |
| 음악 생성 · Instrumental | [ACE Music](https://acemusic.ai) V1 Flash ([공식 저장소](https://github.com/ACE-Music/ACE-Music-V1-Flash), vLLM + PyTorch CUDA) · 모델은 사용자 PC가 공식 저장소에서 직접 받음 | 미지원 |
| Cover 분석 | SheetSage2 · MERT GGUF (YuE2·ACE Music 공용, yue2.cpp로 실행) | SheetSage2 GGUF |
| Vocal/Instrumental Stem | BS-RoFormer ([python-audio-separator](https://github.com/nomadkaraoke/python-audio-separator), CUDA) | BS-RoFormer (MPS) |
| 멀티트랙 Stem (최대 12트랙) | [MVSep Mega 53](https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/tag/v1.0.21) BS-RoFormer · 현악기는 [BS-RoFormer Strings](https://huggingface.co/Jotapemj/bs-roformer-strings) (CUDA) | 동일 (MPS) |
| Stem → MIDI | [dettato](https://github.com/kobimusic/dettato) (Apache-2.0)의 음표·드럼 모델을 트랙마다 실행(악기 구분 단계는 사용하지 않음). 처음 쓸 때 약 0.1 GB를 내려받음 | 동일 |
| 마스터링 | AI 아티팩트 저감(고역 잡음층·뮤지컬 노이즈·대역 플러터)·보컬 디에싱(분리한 보컬의 치찰음만 3.5–14 kHz 대역별로 줄이고 반주는 원본 유지, 보컬이 없으면 분리 여부를 묻고 MVSep Mega 53으로 분리) → FFmpeg 2-pass loudnorm · 오버샘플링 리미터. 정리 단계는 Stem Python 환경(numpy·scipy)에서 실행 | 동일 |
| 악보 보기 | YuE2·ACE Music이 곡을 만들기 전에 쓴 ABC 악보(보컬·악기 멜로디, 코드)를 곡 폴더에 저장 · 크로마 DTW로 음원 시간에 맞춤(Stem Python, CPU) · 피아노 롤 · 오선보([abcjs](https://github.com/paulrosen/abcjs)) · ABC/MIDI/PDF 내보내기 | 동일 |
| 가사 시간 정렬 | Qwen3-ASR-1.7B · Qwen3-ForcedAligner-0.6B + 가사 기반 onset 추정 | 동일 |
| 앨범아트(로컬) | [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (CUDA / Vulkan / CPU) + Z-Image Turbo · FLUX.2 klein 4B GGUF | stable-diffusion.cpp (Metal) |
| 앨범아트(에이전트) | Codex CLI 이미지 도구 | 동일 |
| 가사 영상 렌더링 | 템플릿 39종: Canvas 장면(GPU) + WebCodecs 하드웨어 H.264(최대 4K), 별도 설치 없음 · 음악 결합: FFmpeg | 동일 |
| YouTube 가져오기 | yt-dlp + FFmpeg | 동일 |
| 음악 내보내기 | WAV · MP3 320 kbps(제목·앨범아트 포함) · 둘 다, 여러 곡과 Stem을 한꺼번에 저장 (FFmpeg) | 동일 |
| AI 작사 · 앨범아트 설명문 | Claude Code CLI / Codex CLI | 동일 |

AI 에이전트는 로컬 CLI의 구독 로그인으로만 실행하며 유료 API를 직접 호출하지 않습니다. 앱은 API 키·클라우드 제공자 환경 변수를 하위 프로세스에 전달하지 않고, API 키로 인증된 CLI는 사용하지 않습니다. CLI 실행 파일은 자동으로 찾으며, 필요하면 `BOKS_CLAUDE_PATH`, `BOKS_CODEX_PATH`에 절대 경로를 지정합니다.

## 소스 구성

| 경로 | 내용 |
|---|---|
| `electron/` | 메인 프로세스: 작업 대기열, 엔진 설치·실행, 에이전트 연동, 가사 정렬·영상 제작, 저장소 |
| `src/` | 렌더러(React + TypeScript): 화면과 컴포넌트, 스타일 |
| `engines/` | Python 엔진 스크립트(Stem 분리, 가사 정렬)와 모델 카탈로그 |
| `video-templates/` | 가사·경음악 영상 템플릿 39종의 정보 파일(GPU 장면). 목록은 [video-templates/README.md](video-templates/README.md) |
| `assets/` | 앱 아이콘 |
| `scripts/` | 개발 실행(`dev.mjs`), 아이콘 생성(`icons.mjs`) |

## 라이선스

이 저장소의 소스 코드는 [MIT 라이선스](LICENSE)로 배포합니다. 앱이 설치·실행하는 엔진, 모델, 런타임과 AI CLI는 이 라이선스에 포함되지 않으며 각 배포처의 라이선스와 이용 조건을 따릅니다.

ACE Music V1 Flash 모델은 [ACE Music](https://acemusic.ai)의 커뮤니티 라이선스를 따릅니다. 앱은 모델 가중치를 포함하거나 배포하지 않으며, ACE Music이 설치된 경우 사이드바에 [ACE Music](https://acemusic.ai) 링크를 표시합니다.

「비 내리는 고속도로」와 「익어가는 들녘」 템플릿의 글꼴(`electron/fonts/`)은 네이버의 나눔손글씨 다행체와 나눔명조이며, [SIL Open Font License 1.1](electron/fonts/OFL.txt)을 따릅니다.
