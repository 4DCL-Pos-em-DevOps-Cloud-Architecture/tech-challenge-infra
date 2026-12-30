// Teste de carga do ToggleMaster com k6.
//
// Alvo: GET /evaluate do evaluation-service, a única chamada que passa pelos
// 5 serviços (evaluation -> flag/targeting -> auth; evaluation -> SQS -> analytics).
//
// Uso:
//   k6 run k6-load-test.js                                   # perfil "carga" contra localhost:8004
//   k6 run -e BASE_URL=http://<ingress> k6-load-test.js      # contra o cluster
//   k6 run -e PERFIL=smoke k6-load-test.js                   # 30 s, só para conferir se está tudo de pé
//
// Variáveis (-e NOME=valor):
//   BASE_URL  URL do evaluation-service             (padrão: http://localhost:8004)
//   FLAGS     flags avaliadas, separadas por vírgula (padrão: dark-mode)
//   PERFIL    smoke | carga                          (padrão: carga)
//   RPS       requisições/s no pico do perfil carga  (padrão: 50)
//
// As flags precisam existir no flag-service; flag inexistente responde 200 com
// result=false, mas não passa pelo cache e não representa o uso real.

import http from 'k6/http';
import { check, fail } from 'k6';
import { Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8004').replace(/\/$/, '');
const FLAGS = (__ENV.FLAGS || 'dark-mode').split(',').map((f) => f.trim()).filter(Boolean);
const PERFIL = __ENV.PERFIL || 'carga';
const RPS = parseInt(__ENV.RPS || '50', 10);

// Proporção de avaliações que retornaram true (com regra PERCENTAGE 50, fica perto de 50%).
const flagAtiva = new Rate('flag_ativa');

const perfis = {
  // Conferência rápida: carga baixa e constante.
  smoke: {
    executor: 'constant-arrival-rate',
    rate: 5,
    timeUnit: '1s',
    duration: '30s',
    preAllocatedVUs: 5,
    maxVUs: 20,
  },
  // Apresentação (~8 min): tempo suficiente para o HPA reagir (1 a 2 min) e
  // para os gráficos do Grafana/New Relic mostrarem subida, platô e descida.
  carga: {
    executor: 'ramping-arrival-rate',
    startRate: 1,
    timeUnit: '1s',
    preAllocatedVUs: 20,
    maxVUs: 200,
    stages: [
      { target: Math.max(1, Math.round(RPS / 5)), duration: '1m' }, // aquecimento
      { target: RPS, duration: '2m' }, // subida
      { target: RPS, duration: '4m' }, // platô: aqui o HPA escala
      { target: 0, duration: '1m' }, // descida
    ],
  },
};

if (!perfis[PERFIL]) {
  throw new Error(`PERFIL inválido: "${PERFIL}". Use: ${Object.keys(perfis).join(', ')}`);
}

export const options = {
  scenarios: { evaluate: perfis[PERFIL] },
  thresholds: {
    http_req_failed: ['rate<0.01'], // menos de 1% de erro
    http_req_duration: ['p(95)<500'], // 95% das respostas em menos de 500 ms
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

// Falha cedo se o serviço não estiver de pé, em vez de gerar minutos de erro.
export function setup() {
  const res = http.get(`${BASE_URL}/health`);
  if (res.status !== 200) {
    fail(`evaluation-service indisponível em ${BASE_URL}/health (status ${res.status})`);
  }
  console.log(`Alvo: ${BASE_URL} | perfil: ${PERFIL} | flags: ${FLAGS.join(', ')}`);
}

export default function () {
  const userId = `user-${Math.floor(Math.random() * 10000) + 1}`;
  const flag = FLAGS[Math.floor(Math.random() * FLAGS.length)];

  const res = http.get(
    `${BASE_URL}/evaluate?user_id=${encodeURIComponent(userId)}&flag_name=${encodeURIComponent(flag)}`,
    // Nome fixo: sem ele, cada user_id viraria uma URL diferente nas métricas.
    { tags: { name: 'GET /evaluate' } },
  );

  let body = null;
  try {
    body = res.json();
  } catch (e) {
    body = null;
  }

  check(res, {
    'status 200': (r) => r.status === 200,
    'resposta com result booleano': () => body !== null && typeof body.result === 'boolean',
  });

  if (body !== null && typeof body.result === 'boolean') {
    flagAtiva.add(body.result);
  }
}
