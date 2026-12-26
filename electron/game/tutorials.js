// 🎮 따라 하기 튜토리얼: 단계마다 "무엇을 / 어디서 / 어떻게"와 자동 확인(check)을 가진다.
// check(ctx)는 Unity 프로젝트 파일을 읽어서 { ok, msg } 를 돌려준다. ctx.u = unity 모듈, ctx.dir = 프로젝트 폴더.
const path = require('path');

const isBall = (o) => /ball|공/i.test(o.name);
const isGround = (o) => /ground|floor|바닥/i.test(o.name);
const has = (o, type) => o.components.some((c) => c.type === type);

function sceneObjects(ctx) {
  const scene = ctx.u.latestScene(ctx.dir);
  return scene ? ctx.u.readObjects(scene) : null;
}
const needScene = { ok: false, msg: '저장된 씬이 없어요. Unity에서 Ctrl+S로 씬을 저장해 주세요 (처음이면 Assets/Scenes 폴더에 Lab 같은 이름으로).' };

const SPAWNER_CODE = `using UnityEngine;

// 일정 시간마다 공을 하나씩 떨어뜨리는 스크립트
public class BallSpawner : MonoBehaviour
{
    public GameObject ballPrefab;   // 떨어뜨릴 공 (프리팹을 여기에 끌어다 놓기)
    public float interval = 0.5f;   // 몇 초마다 만들지
    public int maxBalls = 30;       // 최대 개수 (너무 많으면 느려져요)

    float timer;
    int count;

    void Update()
    {
        timer += Time.deltaTime;                       // 지난 프레임부터 흐른 시간 더하기
        if (timer >= interval && count < maxBalls)
        {
            timer = 0f;
            count++;
            // Spawner 위치 근처 아무 데서나
            Vector3 pos = transform.position + new Vector3(Random.Range(-2f, 2f), 0f, Random.Range(-2f, 2f));
            Instantiate(ballPrefab, pos, Quaternion.identity);
        }
    }
}
`;

const PHYSICS_LAB = {
  id: 'physics-lab',
  title: '🧪 물리 시뮬레이션 실험실',
  engine: 'unity',
  desc: '바닥과 공을 만들고 중력·튕김·중력 크기를 바꿔 보며 Unity 물리 엔진을 배워요. 약 40분.',
  projectName: '물리실험실',
  steps: [
    {
      id: 'hub',
      title: 'Unity 설치 도구 + 로그인',
      goal: 'Unity를 설치·관리하는 도구를 깔고 Unity 계정으로 로그인해요 (무료 가입).',
      how: ['🎮 게임 탭 위쪽 [🧩 Unity 준비] 카드에서 ① Unity CLI 설치 → ② 로그인 (브라우저가 열려요).', '또는 아래 [Unity Hub 설치] 버튼으로 Unity Hub를 깔고 Hub에서 로그인해도 돼요.', '라이선스는 Personal(무료)이에요.'],
      action: 'installHub',
      check: (ctx) => (ctx.status.hub || ctx.status.cli ? { ok: true, msg: ctx.status.cli ? 'Unity CLI를 찾았어요.' : 'Unity Hub를 찾았어요.' } : { ok: false, msg: 'Unity CLI나 Unity Hub가 아직 없어요.' }),
    },
    {
      id: 'editor',
      title: 'Unity 6 에디터 설치',
      goal: '실제로 게임을 만드는 프로그램(에디터)을 설치해요. 5~10GB, 20분쯤 걸려요.',
      how: ['🧩 Unity 준비 카드의 ③ [Unity 6 LTS 설치]를 누르면 프로그램 안에서 진행률을 보며 설치돼요.', '(Hub를 쓰면) Hub 왼쪽 Installs → [Install Editor] → Unity 6 (LTS) [Install] → 기본값으로 [Continue].'],
      action: 'openHub',
      check: (ctx) => (ctx.status.editors.length ? { ok: true, msg: `에디터 ${ctx.status.editors[0].version}을 찾았어요.` } : { ok: false, msg: '설치된 에디터가 아직 없어요. Hub에서 설치가 끝났는지 보세요.' }),
    },
    {
      id: 'project',
      title: '실험실 프로젝트 만들기',
      goal: '프로그램의 프로젝트 폴더 안에 Unity 프로젝트를 만들어요.',
      how: ['아래 [프로젝트 만들기]를 누르면 Unity가 열리면서 프로젝트를 만들어요 (처음엔 1~3분).', 'Unity 창이 뜨면 화면 구성을 확인: 왼쪽 Hierarchy(물체 목록), 가운데 Scene(작업 화면), 오른쪽 Inspector(속성), 아래 Project(파일).'],
      action: 'createProject',
      check: (ctx) => (ctx.isProject ? { ok: true, msg: 'Unity 프로젝트가 만들어졌어요.' } : { ok: false, msg: '아직 프로젝트 파일이 없어요. Unity가 다 열릴 때까지 기다려 주세요.' }),
    },
    {
      id: 'ground',
      title: '바닥 만들기',
      goal: '공이 떨어질 바닥(Plane)을 만들어요.',
      how: ['Hierarchy 창 빈 곳에서 오른쪽 클릭 → 3D Object → Plane.', '새로 생긴 Plane을 고른 채 F2(또는 Inspector 맨 위 이름 칸) → 이름을 Ground로.', 'Ctrl+S로 씬 저장 (처음이면 Assets/Scenes에 Lab이라는 이름으로).'],
      check: (ctx) => {
        const objs = sceneObjects(ctx);
        if (!objs) return needScene;
        const g = objs.find(isGround);
        if (!g) return { ok: false, msg: 'Ground라는 이름의 오브젝트가 없어요. 이름을 바꾼 뒤 Ctrl+S를 눌렀는지 확인하세요.' };
        if (!has(g, 'MeshCollider') && !has(g, 'BoxCollider')) return { ok: false, msg: 'Ground에 Collider(충돌 모양)가 없어요. Plane으로 만들었는지 확인하세요.' };
        return { ok: true, msg: '바닥 완성! Plane에는 충돌 모양(Mesh Collider)이 자동으로 붙어 있어요.' };
      },
    },
    {
      id: 'ball',
      title: '공 만들기',
      goal: '공(Sphere)을 만들고 바닥보다 높이 띄워요.',
      how: ['Hierarchy 빈 곳 오른쪽 클릭 → 3D Object → Sphere.', '이름을 Ball로 바꾸기.', 'Inspector → Transform → Position의 Y 칸에 5 입력 (바닥에서 5m 위).', 'Ctrl+S 저장.'],
      check: (ctx) => {
        const objs = sceneObjects(ctx);
        if (!objs) return needScene;
        const b = objs.find(isBall);
        if (!b) return { ok: false, msg: 'Ball이라는 오브젝트가 없어요.' };
        if (!has(b, 'SphereCollider')) return { ok: false, msg: 'Ball에 Sphere Collider가 없어요. 3D Object → Sphere로 만들었나요?' };
        const y = b.components.find((c) => c.position)?.position?.y ?? 0;
        if (y < 2) return { ok: false, msg: `Ball 높이(Y)가 ${y}이에요. Position Y를 5로 바꾸고 저장하세요.` };
        return { ok: true, msg: `공이 ${y}m 위에 떠 있어요. 아직은 중력이 없어서 ▶를 눌러도 안 떨어져요.` };
      },
    },
    {
      id: 'rigidbody',
      title: '중력 주기 (Rigidbody)',
      goal: '공에 물리(질량·중력)를 붙여서 떨어지게 해요.',
      how: ['Hierarchy에서 Ball 고르기.', 'Inspector 맨 아래 [Add Component] → Rigidbody 검색 → 클릭.', 'Ctrl+S 저장 → 화면 위 가운데 ▶(Play) 누르기 → 공이 떨어지는지 보기 → 다시 ▶ 눌러 멈추기.'],
      tip: 'Play 중에 바꾼 값은 멈추면 원래대로 돌아가요. 고칠 땐 멈춘 상태에서!',
      check: (ctx) => {
        const objs = sceneObjects(ctx);
        if (!objs) return needScene;
        const b = objs.find(isBall);
        if (!b) return { ok: false, msg: 'Ball을 찾지 못했어요.' };
        if (!has(b, 'Rigidbody')) return { ok: false, msg: 'Ball에 Rigidbody가 아직 없어요. 붙인 뒤 Ctrl+S!' };
        return { ok: true, msg: '중력 적용 완료! ▶를 누르면 공이 떨어져서 바닥에 멈춰요.' };
      },
    },
    {
      id: 'bounce',
      title: '통통 튀게 하기 (Physics Material)',
      goal: '튕기는 정도(Bounciness)를 정한 재질을 만들어 공에 입혀요.',
      how: [
        'Project 창 Assets 폴더 빈 곳 오른쪽 클릭 → Create → Physics Material (버전에 따라 Physic Material).',
        '이름을 Bouncy로.',
        'Bouncy를 고르고 Inspector에서 Bounciness = 0.8, Bounce Combine = Maximum.',
        'Hierarchy에서 Ball 고르기 → Inspector의 Sphere Collider → Material 칸에 Bouncy를 끌어다 놓기.',
        'Ctrl+S → ▶ 눌러서 통통 튀는지 보기.',
      ],
      check: (ctx) => {
        const mats = ctx.u.physicsMaterials(ctx.dir);
        if (!mats.length) return { ok: false, msg: 'Physics Material 파일이 없어요.' };
        const good = mats.filter((m) => m.bounciness >= 0.5);
        if (!good.length) return { ok: false, msg: `Bounciness가 ${mats[0].bounciness}이에요. 0.8로 올려 보세요.` };
        const objs = sceneObjects(ctx);
        if (!objs) return needScene;
        const b = objs.find(isBall);
        const col = b?.components.find((c) => c.type === 'SphereCollider');
        if (!col?.material?.guid) return { ok: false, msg: '재질은 만들었는데 Ball의 Sphere Collider → Material 칸이 비어 있어요. 끌어다 놓고 Ctrl+S!' };
        if (!good.some((m) => m.guid === col.material.guid)) return { ok: false, msg: 'Ball에 다른 재질이 들어가 있어요. Bounciness 0.8인 Bouncy를 넣어 주세요.' };
        return { ok: true, msg: '통통! 0이면 안 튀고, 1이면 거의 같은 높이까지 튀어요. 값을 바꿔 가며 실험해 보세요.' };
      },
    },
    {
      id: 'spawner',
      title: '스크립트로 공 쏟아붓기',
      goal: 'C# 스크립트로 공을 0.5초마다 하나씩 만들어요 (프리팹 + Instantiate).',
      how: [
        'Hierarchy의 Ball을 Project 창 Assets로 끌어다 놓기 → 파란 아이콘의 Ball 프리팹이 생겨요.',
        'Project 창 오른쪽 클릭 → Create → MonoBehaviour Script (버전에 따라 C# Script) → 이름 BallSpawner.',
        'BallSpawner를 더블클릭해서 열고, 아래 코드를 통째로 붙여넣고 저장.',
        'Hierarchy 오른쪽 클릭 → Create Empty → 이름 Spawner → Position Y = 10.',
        'Spawner에 BallSpawner 스크립트를 끌어다 붙이고, Inspector의 Ball Prefab 칸에 Ball 프리팹을 끌어다 놓기.',
        'Ctrl+S → ▶ 공이 쏟아지는지 보기.',
      ],
      code: SPAWNER_CODE,
      check: (ctx) => {
        const sp = ctx.u.scripts(ctx.dir).find((s) => /Instantiate\s*\(/.test(s.text));
        if (!sp) return { ok: false, msg: 'Instantiate를 쓰는 스크립트가 아직 없어요. 코드를 붙여넣고 저장했나요?' };
        const pf = ctx.u.prefabs(ctx.dir).find((p) => p.objects.some((o) => o.components.some((c) => c.type === 'Rigidbody')));
        if (!pf) return { ok: false, msg: 'Rigidbody가 있는 공 프리팹이 없어요. Hierarchy의 Ball을 Project 창으로 끌어다 놓으세요.' };
        const objs = sceneObjects(ctx);
        if (!objs) return needScene;
        const holder = objs.find((o) => o.components.some((c) => c.type === 'MonoBehaviour' && c.script?.guid === sp.guid));
        if (!holder) return { ok: false, msg: `${sp.name} 스크립트를 씬의 오브젝트(Spawner)에 붙이지 않았어요. 붙이고 Ctrl+S!` };
        return { ok: true, msg: `${holder.name}가 ${pf.name} 프리팹을 찍어내요. interval이나 maxBalls 값을 Inspector에서 바꿔 보세요.` };
      },
    },
    {
      id: 'gravity',
      title: '달 중력 실험',
      goal: '세상의 중력을 지구(-9.81)에서 달(-1.62)로 바꿔서 비교해요.',
      how: ['메뉴 Edit → Project Settings → 왼쪽 Physics.', 'Gravity의 Y를 -1.62로.', '메뉴 File → Save Project (설정 저장).', '▶ 눌러서 공이 천천히 떨어지고 높이 튀는지 보기. 다 보면 -9.81로 돌려도 돼요.'],
      check: (ctx) => {
        const g = ctx.u.gravity(ctx.dir);
        if (!g) return { ok: false, msg: '물리 설정 파일을 못 읽었어요. File → Save Project를 눌러 주세요.' };
        if (Math.abs(g.y - -9.81) < 0.01) return { ok: false, msg: '중력이 아직 지구(-9.81)예요. -1.62로 바꾸고 File → Save Project!' };
        return { ok: true, msg: `중력 y=${g.y}! 중력이 약하면 같은 튕김에도 더 높이, 더 오래 떠 있어요.` };
      },
    },
    {
      id: 'challenge',
      title: '자유 실험 (도전)',
      goal: '배운 걸로 직접 실험을 설계해 봐요. 막히면 ❓ 질문!',
      how: ['경사면: Cube를 만들고 Rotation Z = 20 → 공이 굴러 내려가는지.', '질량: 공 두 개의 Rigidbody Mass를 1과 10으로 → 동시에 떨어질까? (정답: 공기저항이 없으면 같이 떨어져요)', '마찰: 새 재질의 Dynamic Friction을 0으로 → 얼음판처럼 미끄러지는지.', '다 해 보면 [완료]를 누르세요.'],
      manual: true,
    },
  ],
};

const TUTORIALS = [PHYSICS_LAB];
module.exports = { TUTORIALS, SPAWNER_CODE };
