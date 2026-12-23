/** 서버가 켜질 때 한 번. 바깥 연결을 주소마다 3초 기다린다 — 까닭은 scripts/lib/net-connect.mjs(기본 250ms 라 회선이 잠깐 느리면 전부 실패). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const net = await import('net');
    net.setDefaultAutoSelectFamilyAttemptTimeout(3000);
  }
}
