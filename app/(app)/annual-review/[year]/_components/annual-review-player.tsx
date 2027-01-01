"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import useSWR, { mutate as globalMutate } from "swr";
import { Modal, Spin, Tooltip, Typography } from "antd";
import {
  CaretRightOutlined,
  CloseOutlined,
  LeftOutlined,
  PauseOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  RightOutlined
} from "@ant-design/icons";
import type { AnnualReviewData } from "@/lib/types/annual-review";
import { getAnnualReviewScenes } from "@/lib/annual-review/scenes";
import { fetchApiData } from "@/lib/client/fetch-api";
import { postAnnualReviewState } from "@/lib/client/annual-review-client";
import { useGoBack } from "@/lib/client/navigation";
import { AnnualReviewSceneView } from "./annual-review-scene-view";
import styles from "./annual-review.module.css";
const TOOLTIP_Z_INDEX = 1300;
export function AnnualReviewPlayer({ year }: { year: number }) {
  const goBack = useGoBack("/dashboard");
  const { data, error, mutate } = useSWR<AnnualReviewData>(
    `/api/annual-review/${year}`,
    (url: string) => fetchApiData<AnnualReviewData>(url),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  const scenes = useMemo(() => getAnnualReviewScenes(year), [year]);
  const [sceneIndex, setSceneIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [barMode, setBarMode] = useState<"contractAmount" | "invoiceAmount">("contractAmount");
  const [notesOpen, setNotesOpen] = useState(false);
  const [portalReady, setPortalReady] = useState(false);
  const progressRef = useRef(0);
  const playingRef = useRef(true);
  const sceneIndexRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const startedSentRef = useRef(false);
  const completedSentRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    setPortalReady(true);
  }, []);
  const goToScene = useCallback((nextIndex: number) => {
    const clamped = Math.max(0, Math.min(scenes.length - 1, nextIndex));
    const nextProgress = reducedMotionRef.current || !playingRef.current ? 1 : 0;
    sceneIndexRef.current = clamped;
    progressRef.current = nextProgress;
    setSceneIndex(clamped);
    setProgress(nextProgress);
  }, [scenes.length]);
  const goNext = useCallback(() => {
    if (sceneIndexRef.current < scenes.length - 1) goToScene(sceneIndexRef.current + 1);
  }, [goToScene, scenes.length]);
  const goPrev = useCallback(() => {
    if (sceneIndexRef.current > 0) goToScene(sceneIndexRef.current - 1);
  }, [goToScene]);
  const replay = useCallback(() => {
    completedSentRef.current = false;
    const startProgress = reducedMotionRef.current ? 1 : 0;
    sceneIndexRef.current = 0;
    progressRef.current = startProgress;
    setSceneIndex(0);
    setProgress(startProgress);
    setPlaying(!reducedMotionRef.current);
    playingRef.current = !reducedMotionRef.current;
  }, []);
  const togglePlay = useCallback(() => {
    if (!playingRef.current) {
      if (progressRef.current >= 1) {
        if (sceneIndexRef.current >= scenes.length - 1) {
          sceneIndexRef.current = 0;
          setSceneIndex(0);
        }
        progressRef.current = 0;
        setProgress(0);
      }
      playingRef.current = true;
      setPlaying(true);
    } else {
      playingRef.current = false;
      setPlaying(false);
    }
  }, [scenes.length]);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      reducedMotionRef.current = mq.matches;
      if (mq.matches) {
        progressRef.current = 1;
        playingRef.current = false;
        setProgress(1);
        setPlaying(false);
      }
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  useEffect(() => {
    if (!playing || !data) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(Math.max(now - last, 0), 100);
      last = now;
      if (playingRef.current && !document.hidden) {
        const duration = scenes[sceneIndex]?.durationMs ?? 10_000;
        const nextProgress = Math.min(1, progressRef.current + dt / duration);
        progressRef.current = nextProgress;
        setProgress(nextProgress);
        if (nextProgress >= 1) {
          if (sceneIndex < scenes.length - 1) {
            const nextIndex = sceneIndex + 1;
            sceneIndexRef.current = nextIndex;
            progressRef.current = 0;
            setSceneIndex(nextIndex);
            setProgress(0);
          } else {
            playingRef.current = false;
            setPlaying(false);
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, sceneIndex, scenes, data]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        playingRef.current = false;
        setPlaying(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    if (!data || startedSentRef.current) return;
    startedSentRef.current = true;
    void postAnnualReviewState(year, "start").catch(() => {});
  }, [data, year]);
  useEffect(() => {
    if (!data || sceneIndex !== scenes.length - 1 || completedSentRef.current) return;
    completedSentRef.current = true;
    void postAnnualReviewState(year, "complete")
      .then(() => globalMutate("/api/annual-review/prompt"))
      .catch(() => {
        completedSentRef.current = false;
      });
  }, [data, sceneIndex, scenes.length, year]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (notesOpen) {
        if (event.key === "Escape") setNotesOpen(false);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        goBack();
        return;
      }
      if (!data) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      } else if (event.key === " " || event.code === "Space") {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, textarea, select")) return;
        event.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [data, goBack, goNext, goPrev, notesOpen, togglePlay]);
  const currentScene = scenes[sceneIndex] ?? scenes[0]!;
  const isLastScene = sceneIndex === scenes.length - 1;
  if (!portalReady) return null;
  return createPortal(
    <div
      className={styles.stage}
      data-testid="annual-review-stage"
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        pointerStartRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={(event) => {
        if (!event.isPrimary || !pointerStartRef.current || !data) return;
        const dx = event.clientX - pointerStartRef.current.x;
        const dy = event.clientY - pointerStartRef.current.y;
        pointerStartRef.current = null;
        if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx < 0) goNext();
          else goPrev();
        }
      }}
    >
      <header className={styles.topBar}>
        <div className={styles.brand}>
          <span><span className={styles.brandCompany}>{data?.companyName ?? "杭州企泰安全科技"} · </span>{year} 年度回顾</span>
          <span className={styles.scopeTag}>全公司口径</span>
        </div>
        <div className={styles.topActions}>
          <Tooltip title="统计口径与数据说明" zIndex={TOOLTIP_Z_INDEX}>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="查看统计口径说明"
              disabled={!data}
              onClick={() => setNotesOpen(true)}
            >
              <QuestionCircleOutlined />
            </button>
          </Tooltip>
          <Tooltip title="退出年度回顾（Esc）" zIndex={TOOLTIP_Z_INDEX}>
            <button type="button" className={styles.iconBtn} aria-label="退出年度回顾" onClick={goBack}>
              <CloseOutlined />
            </button>
          </Tooltip>
        </div>
      </header>
      {data ? (
        <div className={styles.progressRow} aria-label="年度回顾分幕进度">
          {scenes.map((item, index) => {
            const fillPct = index < sceneIndex ? 100 : index === sceneIndex ? progress * 100 : 0;
            return (
              <button
                key={item.key}
                type="button"
                className={styles.segBtn}
                aria-label={`跳到第 ${index + 1} 幕：${item.title}`}
                aria-current={index === sceneIndex ? "step" : undefined}
                onClick={() => goToScene(index)}
              >
                <span className={styles.segTrack}>
                  <span className={styles.segFill} style={{ display: "block", width: `${fillPct}%` }} />
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {error && !data ? (
        <div className={styles.centerState}>
          <div style={{ textAlign: "center", maxWidth: 440 }}>
            <h2 style={{ color: "#f5f7fa", fontSize: 22, marginBottom: 12 }}>年度回顾数据加载失败</h2>
            <p style={{ color: "#a9b7c9", fontSize: 14, lineHeight: 1.7, marginBottom: 22 }}>
              {(error as Error).message || "网络或服务异常，请稍后重试。"}
            </p>
            <div className={styles.actionRow} style={{ marginTop: 0 }}>
              <button type="button" className={styles.actionPrimary} onClick={() => void mutate()} aria-label="重新加载">
                重新加载
              </button>
              <button type="button" className={styles.actionSecondary} onClick={goBack} aria-label="返回上一页">
                返回上一页
              </button>
            </div>
          </div>
        </div>
      ) : !data ? (
        <div className={styles.centerState} aria-busy="true">
          <div style={{ textAlign: "center", color: "#c8d3e1", fontSize: 14 }}>
            <Spin size="large" />
            <div style={{ marginTop: 16 }}>正在为你整理 {year} 年的经营数据…</div>
          </div>
        </div>
      ) : (
        <main className={styles.sceneViewport} data-testid="annual-review-scene" data-scene-key={currentScene.key}>
          <AnnualReviewSceneView
            data={data}
            scene={currentScene}
            t={progress}
            barMode={barMode}
            onBarModeChange={setBarMode}
            onReplay={replay}
          />
        </main>
      )}
      {data ? (
        <footer className={styles.bottomBar}>
          <div className={styles.controlGroup}>
            <Tooltip title="上一幕（←）" zIndex={TOOLTIP_Z_INDEX}>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="上一幕"
                disabled={sceneIndex === 0}
                onClick={goPrev}
              >
                <LeftOutlined />
              </button>
            </Tooltip>
            <Tooltip title={playing ? "暂停（空格）" : "播放（空格）"} zIndex={TOOLTIP_Z_INDEX}>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={playing ? "暂停播放" : "继续播放"}
                onClick={togglePlay}
              >
                {playing ? <PauseOutlined /> : <CaretRightOutlined />}
              </button>
            </Tooltip>
            <Tooltip title="下一幕（→）" zIndex={TOOLTIP_Z_INDEX}>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="下一幕"
                disabled={isLastScene}
                onClick={goNext}
              >
                <RightOutlined />
              </button>
            </Tooltip>
            <Tooltip title="重新播放" zIndex={TOOLTIP_Z_INDEX}>
              <button type="button" className={styles.iconBtn} aria-label="从头重新播放" onClick={replay}>
                <ReloadOutlined />
              </button>
            </Tooltip>
            <span className={styles.counter}>
              {String(sceneIndex + 1).padStart(2, "0")} / {String(scenes.length).padStart(2, "0")}
            </span>
          </div>
          <div className={styles.sceneFootTitle}>{currentScene.title}</div>
          <div style={{ fontSize: 12, color: "#8b9bb0", flexShrink: 0 }}>
            {playing ? "自动播放中" : "已暂停"}
          </div>
        </footer>
      ) : null}
      <Modal
        open={notesOpen}
        zIndex={TOOLTIP_Z_INDEX}
        title={`${year} 年度回顾 · 统计口径说明`}
        footer={null}
        destroyOnHidden
        onCancel={() => setNotesOpen(false)}
        width="min(620px, calc(100vw - 24px))"
      >
        {data ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div><Typography.Text strong>统计区间：</Typography.Text><Typography.Text>{year}.01.01 00:00:00 至 {year}.12.31 23:59:59.999（东八区）</Typography.Text></div>
            <div><Typography.Text strong>生成时点：</Typography.Text><Typography.Text>{data.generatedAt.slice(0, 10)}（服务端 10 分钟缓存回算）</Typography.Text></div>
            <div><Typography.Text strong>客户口径：</Typography.Text><Typography.Text>{data.notes.newCustomerNote}</Typography.Text></div>
            <div><Typography.Text strong>实收口径：</Typography.Text><Typography.Text>{data.notes.paymentNote}</Typography.Text></div>
            <div><Typography.Text strong>逾期口径：</Typography.Text><Typography.Text>{data.notes.overdueNote}</Typography.Text></div>
            <div><Typography.Text strong>历史回算说明：</Typography.Text><Typography.Text>{data.notes.historicalNote}</Typography.Text></div>
            <div><Typography.Text type="secondary" style={{ fontSize: 12 }}>键盘 ←/→ 切换分幕，空格播放或暂停，Esc 退出；触屏左右滑动切幕。</Typography.Text></div>
          </div>
        ) : null}
      </Modal>
    </div>,
    document.body
  );
}
