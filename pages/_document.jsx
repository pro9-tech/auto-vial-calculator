import { Html, Head, Main, NextScript } from 'next/document'

// 문서 전체의 기본 언어(한국어)와 조판(Productive: 업무용 기본)을 지정하는 파일입니다.
export default function Document() {
  return (
    <Html lang="ko" data-typeset="productive">
      <Head>
        {/* JT 디자인 시스템 v5.0 코어 스타일시트 (설치 2절 원칙) */}
        <link rel="stylesheet" href="https://ds.janytree.app/v5/jt-tokens.css" />
        <link rel="stylesheet" href="https://ds.janytree.app/v5/jt-utilities.css" />

        {/* 구글 폰트 사전 연결 (아이콘 로딩 속도 최적화) */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />

        {/* 일반 화면 아이콘(.jt-ico) 공식 아이콘 폰트 로드 (반드시 display=block 사용) */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=block"
        />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  )
}
