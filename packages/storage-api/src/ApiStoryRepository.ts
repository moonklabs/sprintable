import type { IStoryRepository, Story, CreateStoryInput, UpdateStoryInput, BulkUpdateItem, StoryComment, StoryListFilters, RepositoryScopeContext } from '@sprintable/core-storage';
import type { PaginationOptions } from '@sprintable/core-storage';
import { fastapiCall } from './utils';

export class ApiStoryRepository implements IStoryRepository {
  constructor(private readonly accessToken: string = '') {}

  async create(input: CreateStoryInput): Promise<Story> {
    return fastapiCall<Story>('POST', '/api/v2/stories', this.accessToken, { body: input, orgId: input.org_id });
  }

  async list(filters: StoryListFilters): Promise<Story[]> {
    return fastapiCall<Story[]>('GET', '/api/v2/stories', this.accessToken, {
      // RC1: cursor + limit 전달 (CB-S4 cursor 페이징)
      // story ca37b2b0: ids가 있으면 배치 lookup(BE #2131) — comma-separated로 그대로 전달.
      // story 083176e8 — q(제목검색)가 이 query 객체에서 소실돼 있었다(까심 #2148 QA 적출).
      // StoryListFilters엔 이미 q 필드가 있었고 BE #2149도 이미 title ILIKE를 지원하는데,
      // 이 한 줄이 빠져 있어 검색이 전 구간(FE→BE) 중 정확히 여기서만 끊겨 장식이 됐다.
      query: {
        project_id: filters.project_id, epic_id: filters.epic_id, sprint_id: filters.sprint_id,
        assignee_id: filters.assignee_id, status: filters.status, q: filters.q,
        cursor: filters.cursor, limit: filters.limit,
        ids: filters.ids?.join(','),
        // story #2534(E-FLOW-V4 S4) — BE(stories.py:137)는 이미 unattached 쿼리를 받는데
        // 이 query 객체엔 없었다(q 소실 083176e8과 같은 클래스).
        unattached: filters.unattached,
        // story #2283(참조 후보 해소) — BE(stories.py:93)는 이미 story_number 필터를 받는데
        // 이 query 객체엔 없었다(q 소실 083176e8과 같은 클래스 — 있는 필드가 여기서만 빠짐).
        story_number: filters.story_number,
        // story #2328(C-11 ㉡층, PR#2659) — 같은 클래스 재발 방지로 처음부터 여기 포함.
        boost_candidates_from: filters.boost_candidates_from,
        // story #3019(실사고 처방) — BE(stories.py) epic_ids/include_unassigned/
        // done_within_days 3종. epic_ids는 comma-separated로(ids와 동형 관례).
        epic_ids: filters.epic_ids?.join(','),
        include_unassigned: filters.epic_unassigned,
        done_within_days: filters.done_within_days,
        // story #3148/#3160 — 같은 클래스 재발(q/unattached/story_number/boost_candidates_
        // from/epic_ids류와 동형) 방지로 신설과 동시에 여기 포함. no_sprint는 여기 없음(위
        // interface 주석 참조 — cursor 페이지네이션과 안 섞인다, route.ts 조기분기 전용).
        exclude_status: filters.exclude_status,
        // story #4329 — `unassigned`(담당자 없음)가 이 query 객체에서 빠져 BE로 안 갔다(같은 클래스). BE 이름은 no_assignee
        // (BE include_unassigned = 에픽 없음과 헷갈리지 않게 갈랐다). priority도 BE가 이제 받는다.
        no_assignee: filters.unassigned,
        priority: filters.priority,
        // story 5157 (K2) — rows only (the long text columns come back null); `true` only, so every other caller's URL is byte-for-byte what it was
        slim: filters.slim ? true : undefined,
      },
    });
  }

  async backlog(projectId: string): Promise<Story[]> {
    return fastapiCall<Story[]>('GET', '/api/v2/stories', this.accessToken, {
      query: { project_id: projectId, no_sprint: true },
    });
  }

  async getById(id: string, _scope?: RepositoryScopeContext): Promise<Story> {
    return fastapiCall<Story>('GET', `/api/v2/stories/${id}`, this.accessToken);
  }

  async getByIdWithDetails(id: string, scope?: RepositoryScopeContext): Promise<Story & { tasks: unknown[] }> {
    const story = await this.getById(id, scope);
    const tasks = await fastapiCall<unknown[]>('GET', '/api/v2/tasks', this.accessToken, { query: { story_id: id } });
    return { ...story, tasks };
  }

  async update(id: string, input: UpdateStoryInput): Promise<Story> {
    return fastapiCall<Story>('PATCH', `/api/v2/stories/${id}`, this.accessToken, { body: input });
  }

  async delete(id: string): Promise<void> {
    await fastapiCall<void>('DELETE', `/api/v2/stories/${id}`, this.accessToken);
  }

  async bulkUpdate(items: BulkUpdateItem[]): Promise<Story[]> {
    return Promise.all(items.map(({ id, ...patch }) => this.update(id, patch)));
  }

  async addComment(input: { story_id: string; content: string; created_by: string }): Promise<StoryComment> {
    return fastapiCall<StoryComment>('POST', `/api/v2/stories/${input.story_id}/comments`, this.accessToken, { body: { content: input.content, created_by: input.created_by } });
  }

  async getComments(storyId: string, options?: PaginationOptions): Promise<StoryComment[]> {
    return fastapiCall<StoryComment[]>('GET', `/api/v2/stories/${storyId}/comments`, this.accessToken, {
      query: { cursor: options?.cursor, limit: options?.limit },
    });
  }

  async getActivities(storyId: string, options?: PaginationOptions): Promise<unknown[]> {
    return fastapiCall<unknown[]>('GET', `/api/v2/stories/${storyId}/activities`, this.accessToken, {
      query: { cursor: options?.cursor, limit: options?.limit },
    });
  }

  async addActivity(input: { story_id: string; org_id: string; actor_id: string; action_type: string; old_value?: string | null; new_value?: string | null }): Promise<void> {
    await fastapiCall<void>('POST', `/api/v2/stories/${input.story_id}/activities`, this.accessToken, { body: input });
  }
}
