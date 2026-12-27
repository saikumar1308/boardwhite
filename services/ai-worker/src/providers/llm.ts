import type { BoardObject } from '@mirro/shared';
import { MockAiProvider } from './mock.js';
import type { AiProvider, ClusterPlan, CritiquePlan, DiagramPlan, SummaryPlan, VoicePlan } from './types.js';

async function callOpenAiJson<T>(apiKey: string, model: string, system: string, user: string): Promise<T> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.2,
    }),
  });
  if (!res.ok) throw new Error(`OpenAI API error (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI returned empty response');
  return JSON.parse(content) as T;
}

async function callAnthropicJson<T>(apiKey: string, model: string, system: string, user: string): Promise<T> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1500,
      system: `${system}\nRespond ONLY with valid JSON.`,
      messages: [{ role: 'user', content: user }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API error (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { content?: Array<{ text?: string }> };
  const raw = data.content?.[0]?.text ?? '';
  const jsonStart = raw.indexOf('{');
  const jsonEnd = raw.lastIndexOf('}');
  if (jsonStart === -1 || jsonEnd === -1) throw new Error('Anthropic response did not contain JSON');
  return JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as T;
}

export class LlmAiProvider implements AiProvider {
  name: 'openai' | 'anthropic';
  private apiKey: string;
  private model: string;
  private fallback = new MockAiProvider();

  constructor(name: 'openai' | 'anthropic', apiKey: string, model: string) {
    this.name = name;
    this.apiKey = apiKey;
    this.model = model;
  }

  private async ask<T>(system: string, user: string): Promise<T> {
    if (this.name === 'openai') {
      return callOpenAiJson<T>(this.apiKey, this.model, system, user);
    }
    return callAnthropicJson<T>(this.apiKey, this.model, system, user);
  }

  async clusterStickies(stickies: BoardObject[], prompt?: string): Promise<ClusterPlan> {
    try {
      return await this.ask<ClusterPlan>(
        'You cluster whiteboard sticky notes into themes. Return JSON: {"groups":[{"theme":"...","color":"rgba(219,234,254,0.55)","strokeColor":"#2563EB","stickyIds":["..."]}]}',
        `Instruction: ${prompt ?? 'Group by theme'}\nStickies: ${JSON.stringify(stickies.map((s) => ({ id: s.id, text: s.text })))}`
      );
    } catch {
      return this.fallback.clusterStickies(stickies);
    }
  }

  async generateDiagram(prompt: string): Promise<DiagramPlan> {
    try {
      return await this.ask<DiagramPlan>(
        'Generate a layered architecture diagram. Return JSON: {"title":"...","nodes":[{"key":"a","label":"...","type":"rect|ellipse","layer":0,"color":"#DBEAFE","strokeColor":"#2563EB"}],"edges":[{"from":"a","to":"b","label":"HTTPS"}]}',
        prompt
      );
    } catch {
      return this.fallback.generateDiagram(prompt);
    }
  }

  async summarizeBoard(objects: BoardObject[], prompt?: string): Promise<SummaryPlan> {
    try {
      return await this.ask<SummaryPlan>(
        'Summarize a collaborative whiteboard. Return JSON: {"text":"...","themes":["..."],"actionItems":[{"text":"...","priority":"high|medium|low"}]}',
        `Focus: ${prompt ?? 'Overall summary'}\nObjects: ${JSON.stringify(objects.slice(0, 80).map((o) => ({ type: o.type, text: o.text })))}`
      );
    } catch {
      return this.fallback.summarizeBoard(objects);
    }
  }

  async critiqueDesign(objects: BoardObject[], prompt?: string): Promise<CritiquePlan> {
    try {
      return await this.ask<CritiquePlan>(
        'Critique a system design diagram. Return JSON: {"comments":[{"objectId":"id or null","severity":"info|warning|critical","body":"..."}]}',
        `Focus: ${prompt ?? 'Scalability, reliability, security'}\nObjects: ${JSON.stringify(objects.slice(0, 80).map((o) => ({ id: o.id, type: o.type, text: o.text })))}`
      );
    } catch {
      return this.fallback.critiqueDesign(objects);
    }
  }

  async voiceToStickies(transcript: string): Promise<VoicePlan> {
    try {
      return await this.ask<VoicePlan>(
        'Split a spoken brainstorming transcript into atomic sticky notes. Return JSON: {"stickies":[{"text":"...","color":"#FEF08A"}]}',
        transcript
      );
    } catch {
      return this.fallback.voiceToStickies(transcript);
    }
  }
}
