import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isTaskCompletedOnDate, isTaskOnDate } from '../src/utils/taskDates.js';
import type { Task } from '../src/types.js';
import { localDate, offsetDate } from './_reminder-policy.js';
import { insertDistinctTask, readTasks } from './_persistence.js';

const timezone = 'America/Sao_Paulo';
const date = z.string().regex(/^[1-9]\d{3}-\d{2}-\d{2}$/).refine(value => {
  const instant = new Date(value + 'T12:00:00Z');
  return Number.isFinite(instant.valueOf()) && instant.toISOString().slice(0, 10) === value;
}, 'Data inválida. Use AAAA-MM-DD.');
const label = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/);
const weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7)
  .refine(days => new Set(days).size === days.length, 'Informe cada dia da semana uma única vez.');

export const consultation = z.strictObject({
  inicio: date.optional().describe('Primeiro dia em Brasília, inclusive. O padrão é hoje.'),
  fim: date.optional().describe('Último dia em Brasília, inclusive. O padrão é o primeiro dia. Máximo de 31 dias.'),
  pagina: z.number().int().min(1).max(10000).optional().describe('Página de até 50 ocorrências. O padrão é 1.'),
});

export const registration = z.strictObject({
  titulo: label(160),
  horario: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).describe('Horário local de Brasília em HH:mm, sem offset.'),
  data: date.optional().describe('Data do compromisso ou da primeira ocorrência mensal. Omita para recorrência semanal.'),
  categoria: label(80).optional(),
  notas: z.string().trim().max(2000).regex(/^[^\x00-\x08\x0b-\x1f\x7f]*$/).optional(),
  prioridade: z.boolean().optional(),
  recorrencia: z.enum(['nenhuma', 'semanal', 'mensal']).optional().describe('Mensal repete no dia de data.'),
  diasDaSemana: weekdays.optional().describe('Somente para recorrência semanal. 0=domingo, 6=sábado.'),
});

export class AgendaInputError extends Error {}

function occurrence(task: Task, date: string) {
  return {
    id: task.id, titulo: task.title, data: date, horario: task.time, categoria: task.category,
    notas: task.notes, prioridade: task.priority, concluido: isTaskCompletedOnDate(task, date),
    recorrencia: task.recurrence === 'mensal' || task.recurrence === 'semanal' ? task.recurrence : 'nenhuma',
    ...(task.recurrence === 'semanal' ? { diasDaSemana: task.recurrenceDays?.map(Number) } : {}),
    ...(task.recurrence === 'mensal' ? { diaDoMes: Number(task.recurrenceDay) } : {}),
  };
}

export async function consultAgenda(getDb: () => Promise<any>, input: z.infer<typeof consultation>) {
  const inicio = input.inicio ?? localDate(new Date());
  const fim = input.fim ?? inicio;
  const pagina = input.pagina ?? 1;
  const days = (Date.parse(fim) - Date.parse(inicio)) / 86400000;
  if (days < 0 || days > 30) throw new AgendaInputError('Informe um intervalo de 1 a 31 dias, em ordem cronológica.');

  const tasks: Task[] = await readTasks(await getDb());
  const sortedTasks = tasks.map(task => {
    // Older weekly records can store a single weekday in recurrenceDay.
    if (task.recurrence === 'semanal' && !task.recurrenceDays?.length && /^[0-6]$/.test(task.recurrenceDay ?? '')) {
      return { ...task, recurrenceDays: [task.recurrenceDay!] };
    }
    return task;
  }).sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const compromissos: ReturnType<typeof occurrence>[] = [];
  const start = (pagina - 1) * 50;
  let total = 0;
  for (let day = 0; day <= days; day++) {
    const current = offsetDate(inicio, day);
    for (const task of sortedTasks) {
      if (!isTaskOnDate(task, current)) continue;
      if (total >= start && compromissos.length < 50) compromissos.push(occurrence(task, current));
      total++;
    }
  }
  return { fusoHorario: timezone, inicio, fim, pagina, total, proximaPagina: total > start + 50 ? pagina + 1 : null, compromissos };
}

export async function registerAppointment(getDb: () => Promise<any>, input: z.infer<typeof registration>) {
  const weekly = input.recorrencia === 'semanal';
  if (weekly ? !input.diasDaSemana || input.data !== undefined : !input.data || input.diasDaSemana !== undefined) {
    throw new AgendaInputError('Para recorrência semanal, informe diasDaSemana sem data. Nos demais casos, informe data sem diasDaSemana.');
  }
  const task: Task = {
    id: randomUUID(), title: input.titulo, time: input.horario, date: input.data ?? '',
    category: input.categoria ?? 'Geral', icon: 'Circle', completed: false,
    priority: input.prioridade ?? false, notes: input.notas ?? '',
    recurrence: weekly ? 'semanal' : input.recorrencia === 'mensal' ? 'mensal' : 'none',
    recurrenceDay: input.recorrencia === 'mensal' ? String(Number(input.data!.slice(-2))) : '',
    recurrenceDays: input.diasDaSemana?.slice().sort((a, b) => a - b).map(String),
  };
  const saved = await insertDistinctTask(await getDb(), task);
  if (!saved) throw new AgendaInputError('Já existe um compromisso com o mesmo título, horário e padrão de recorrência.');
  return { fusoHorario: timezone, compromisso: { ...occurrence(saved, saved.date), data: saved.date || null } };
}
