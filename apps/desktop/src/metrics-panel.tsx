import { useEffect, useRef, useState } from 'react';
import { Api, ApiError } from './api';
import type { Metrics } from './types';
import { metricsCsv, metricsPath } from './metrics-export';

const number = (value: number | null, suffix = '') =>
  value === null
    ? 'Sin medir'
    : new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 }).format(value) + suffix;
export function MetricsPanel({
  api,
  disabled,
  onUnauthorized,
}: {
  api: Api;
  disabled: boolean;
  onUnauthorized: () => void;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [scope, setScope] = useState<'operational' | 'simulated' | 'all'>('operational');
  const [data, setData] = useState<Metrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  async function load(start = from, end = to) {
    const current = ++sequence.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.request<Metrics>(metricsPath(start, end, scope));
      if (current === sequence.current) setData(result);
    } catch (cause) {
      if (current === sequence.current) {
        setError(
          cause instanceof ApiError
            ? cause.message
            : cause instanceof Error
              ? cause.message
              : 'No se pudieron consultar los indicadores.',
        );
        if (cause instanceof ApiError && cause.status === 401) unauthorized.current();
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }
  useEffect(() => {
    void load('', '');
    return () => {
      sequence.current++;
    };
  }, [api]);
  function download() {
    if (!data) return;
    const blob = new Blob([metricsCsv(data)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'copiloto-metricas-' + new Date().toISOString().slice(0, 10) + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="panel metrics-panel" aria-labelledby="metrics-title">
      <div className="section-header">
        <div>
          <h2 id="metrics-title">Indicadores de operación</h2>
          <p>
            Datos registrados y evaluaciones del personal. Los valores ausentes se muestran como sin
            medir.
          </p>
        </div>
        <button disabled={!data || loading} onClick={download}>
          Exportar métricas CSV
        </button>
      </div>
      <form
        className="metrics-filters"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && !loading) void load();
        }}
      >
        <label>
          Desde (hora local)
          <input
            type="datetime-local"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        <label>
          Hasta (exclusivo, hora local)
          <input type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label>
          Alcance de los datos
          <select
            aria-label="Alcance de los datos"
            value={scope}
            onChange={(event) => setScope(event.target.value as typeof scope)}
          >
            <option value="operational">Operación · excluye simulaciones</option>
            <option value="simulated">Sólo simulaciones</option>
            <option value="all">Todos · incluye simulaciones</option>
          </select>
        </label>
        <button className="primary" disabled={disabled || loading} type="submit">
          {loading ? 'Consultando…' : 'Consultar métricas'}
        </button>
      </form>
      {error && (
        <p className="error-message metrics-message" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <p className="metrics-message">
            Período aplicado:{' '}
            {data.period.from
              ? new Date(data.period.from).toLocaleString('es-CL')
              : 'Sin límite inferior'}{' '}
            →{' '}
            {data.period.to
              ? new Date(data.period.to).toLocaleString('es-CL')
              : 'Sin límite superior'}
            ; fin exclusivo. Las fechas se convierten desde la hora local del PC.
          </p>
          <p className="metrics-message">
            Alcance aplicado:{' '}
            {data.scope === 'simulated'
              ? 'Sólo simulaciones'
              : data.scope === 'all'
                ? 'Todos, incluye simulaciones'
                : data.scope === 'operational'
                  ? 'Operación, excluye simulaciones'
                  : 'No informado por el servidor'}
            . Este filtro no certifica que los datos procedan de un piloto real.
          </p>
          <div className="metrics-table table-container">
            <table>
              <caption>Datos del período y cobertura de respuesta útil</caption>
              <thead>
                <tr>
                  <th>Indicador</th>
                  <th>Resultado</th>
                  <th>Interpretación</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Pedidos creados</th>
                  <td>{data.ordersTotal}</td>
                  <td>Por fecha de creación del pedido.</td>
                </tr>
                <tr>
                  <th>Mensajes registrados</th>
                  <td>{data.messagesTotal}</td>
                  <td>Entrantes y salientes en el período.</td>
                </tr>
                <tr>
                  <th>Consultas entrantes</th>
                  <td>{data.usefulResponse.inboundQueries}</td>
                  <td>Denominador de cobertura.</td>
                </tr>
                <tr>
                  <th>Consultas evaluadas</th>
                  <td>{data.usefulResponse.samples}</td>
                  <td>Con una respuesta útil seleccionada por el personal.</td>
                </tr>
                <tr>
                  <th>Consultas sin medir</th>
                  <td>{data.usefulResponse.unmeasuredQueries}</td>
                  <td>No se interpretan como respuestas fallidas ni rápidas.</td>
                </tr>
                <tr>
                  <th>Cobertura de evaluación</th>
                  <td>{number(data.usefulResponse.measurementCoveragePercent, ' %')}</td>
                  <td>Evaluadas / consultas entrantes.</td>
                </tr>
                <tr>
                  <th>Mediana de respuesta útil</th>
                  <td>{number(data.usefulResponse.medianSeconds, ' s')}</td>
                  <td>Sólo consultas evaluadas; tiempos de registro local.</td>
                </tr>
                <tr>
                  <th>Respuesta útil menor a 60 segundos</th>
                  <td>{number(data.usefulResponse.percentUnder60, ' %')}</td>
                  <td>Sólo consultas evaluadas; 60 s exactos no cumplen.</td>
                </tr>
                <tr>
                  <th>Conversaciones humanas actuales</th>
                  <td>{data.conversationsAwaitingHuman}</td>
                  <td>Cola actual global, independiente del período.</td>
                </tr>
              </tbody>
            </table>
          </div>
          {(data.marketplaces || data.assistant) && (
            <div className="metrics-table table-container">
              <table>
                <caption>Ingreso automático y actividad del asistente</caption>
                <thead>
                  <tr>
                    <th>Indicador</th>
                    <th>Resultado</th>
                    <th>Alcance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.marketplaces && (
                    <>
                      <tr>
                        <th>Registros de plataformas</th>
                        <td>{data.marketplaces.recordsTotal}</td>
                        <td>
                          Producción: {data.marketplaces.productionRecords}; sandbox:{' '}
                          {data.marketplaces.sandboxRecords}.
                        </td>
                      </tr>
                      <tr>
                        <th>Pedidos ingresados automáticamente</th>
                        <td>{data.marketplaces.ordersAutoEntered}</td>
                        <td>Ingreso sin transcripción, separado de aceptación y entrega.</td>
                      </tr>
                      <tr>
                        <th>Registros externos en revisión</th>
                        <td>{data.marketplaces.reviewRecords}</td>
                        <td>Cancelados: {data.marketplaces.cancelledRecords}.</td>
                      </tr>
                    </>
                  )}
                  {data.assistant && (
                    <>
                      <tr>
                        <th>Eventos del asistente recibidos</th>
                        <td>{data.assistant.receivedEvents}</td>
                        <td>
                          Derivados a humano: {data.assistant.humanRequiredEvents}; fallidos:{' '}
                          {data.assistant.failedEvents}.
                        </td>
                      </tr>
                      <tr>
                        <th>Respuestas preparadas</th>
                        <td>{data.assistant.preparedResponses}</td>
                        <td>No equivale a resolución automatizada.</td>
                      </tr>
                      <tr>
                        <th>Respuestas simuladas</th>
                        <td>{data.assistant.simulatedResponses}</td>
                        <td>Sin envío real.</td>
                      </tr>
                      <tr>
                        <th>Respuestas aceptadas por proveedor</th>
                        <td>{data.assistant.providerAcceptedResponses}</td>
                        <td>No certifica entrega al cliente.</td>
                      </tr>
                      <tr>
                        <th>Estado externo entregado / leído</th>
                        <td>
                          {data.assistant.providerDeliveredResponses} /{' '}
                          {data.assistant.providerReadResponses}
                        </td>
                        <td>Según callbacks registrados.</td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
              {data.marketplaces && <p className="metrics-message">{data.marketplaces.note}</p>}
              {data.assistant && <p className="metrics-message">{data.assistant.note}</p>}
            </div>
          )}
          <p className="metrics-message">{data.evaluationNote}</p>
          <p className="metrics-message">
            Automatización, errores, tiempo ahorrado, facilidad de uso y costo requieren las
            observaciones del piloto y una línea base. Esta pantalla no declara ROI ni costo cero
            por falta de datos.
          </p>
        </>
      )}
    </section>
  );
}
