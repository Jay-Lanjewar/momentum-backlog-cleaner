import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { selectQuestion } from "@/focusShield/adaptive";
import { inferSubject, inferTopic, normalizeBoard, parseGrade, topicsFor } from "@/focusShield/curriculum";
import { questionsFor } from "@/focusShield/questions";
import { validateAnswer } from "@/focusShield/validation";
import { useBacklogItem } from "@/services/hooks";
import { useTheme } from "@/theme/ThemeProvider";
import type { ChallengeQuestion } from "@/focusShield/types";

interface Props {
  visible: boolean;
  onClose: () => void;
  onCorrect: () => void;
  onLeaveIncomplete: () => void;
  onEmergencyExit: () => void;
  userId: string;
  backlogItemId: string;
  taskTitle: string;
  courseName: string;
  className: string | null;
  boardName: string | null;
}

type Feedback = { correct: boolean; explanation: string; answer: string };
type UnavailableReason =
  | "missing_grade"
  | "unsupported_subject"
  | "unrecognized_topic"
  | "no_approved_question"
  | "selection_failure"
  | "validation_failure";

const UNAVAILABLE_COPY: Record<UnavailableReason, string> = {
  missing_grade: "Grade information is missing or invalid. Update your profile, or leave without completing.",
  unsupported_subject: "This course is not covered by the approved Focus Shield curriculum yet.",
  unrecognized_topic: "This task topic could not be identified confidently. No unrelated question will be used.",
  no_approved_question: "No approved question is available for this topic and grade. No substitute question will be used.",
  selection_failure: "The question could not be selected safely. No answer was accepted.",
  validation_failure: "The answer could not be validated safely. No answer was accepted.",
};

/** A single-question exit checkpoint. Dismissal always returns to Focus. */
export function FocusShieldChallenge({ visible, onClose, onCorrect, onLeaveIncomplete, onEmergencyExit, userId, backlogItemId, taskTitle, courseName, className, boardName }: Props) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const compactHeader = width < 360 || fontScale >= 1.3;
  const { data: item, isLoading, error } = useBacklogItem(visible ? backlogItemId : null);
  const [question, setQuestion] = useState<ChallengeQuestion | null>(null);
  const [answer, setAnswer] = useState<string | string[]>("");
  const [hintVisible, setHintVisible] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const seenIdsRef = useRef<string[]>([]);
  const [unavailableReason, setUnavailableReason] = useState<UnavailableReason | null>(null);
  const submitted = useRef(false);
  const exitContinuationSubmitted = useRef(false);
  const mountedRef = useRef(false);

  const grade = parseGrade(className);
  const board = normalizeBoard(boardName);
  const courseSubject = inferSubject(courseName);
  const subject = courseSubject;
  const taskContext = `${taskTitle} ${item?.title ?? ""} ${item?.description ?? ""}`;
  const topicId = subject ? inferTopic(taskContext, subject) : null;
  const topic = subject ? topicsFor(grade, board, subject).find((entry) => entry.id === topicId) : null;
  const selectionContextKey = JSON.stringify([userId, backlogItemId, grade, board, subject, topicId]);
  const selectedContextRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  function nextQuestion(exclude: string[] = seenIdsRef.current) {
    setUnavailableReason(null);
    if (grade === null) {
      setUnavailableReason("missing_grade");
      return;
    }
    if (!subject) {
      setUnavailableReason("unsupported_subject");
      return;
    }
    if (!topicId) {
      setUnavailableReason("unrecognized_topic");
      return;
    }
    if (!topic) {
      setUnavailableReason("no_approved_question");
      return;
    }

    try {
      const eligibleSkills = topic.skills
        .filter((skill) => questionsFor(topic.id, grade, board ?? "").some((entry) => entry.subject === subject && entry.skill === skill));

      for (const skill of eligibleSkills) {
        const selected = selectQuestion(topic.id, grade, board ?? "", 1, exclude, skill);
        if (selected && (selected.subject !== subject || selected.topic !== topic.id)) {
          setQuestion(null);
          setUnavailableReason("selection_failure");
          return;
        }
        if (selected) {
          submitted.current = false;
          exitContinuationSubmitted.current = false;
          setQuestion(selected);
          seenIdsRef.current = exclude.includes(selected.id) ? exclude : [...exclude, selected.id];
          setAnswer("");
          setHintVisible(false);
          setFeedback(null);
          setUnavailableReason(null);
          return;
        }
      }
      setQuestion(null);
      setUnavailableReason("no_approved_question");
    } catch {
      setQuestion(null);
      setUnavailableReason("selection_failure");
    }
  }

  useEffect(() => {
    if (!visible) {
      selectedContextRef.current = null;
      return;
    }
    if (selectedContextRef.current === selectionContextKey) return;
    selectedContextRef.current = selectionContextKey;
    Promise.resolve().then(() => {
      if (!mountedRef.current || selectedContextRef.current !== selectionContextKey) return;
      seenIdsRef.current = [];
      setFeedback(null);
      setQuestion(null);
      setUnavailableReason(null);
      nextQuestion([]);
    });
    // Only a semantic context change selects another question. Task title or
    // description refreshes that retain the same topic do not reset the attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, selectionContextKey, item?.title, item?.description]);

  const answerPresent = Array.isArray(answer) ? answer.length > 0 : answer.trim().length > 0;
  const choices = question?.choices ?? (question?.answerType === "true-false" ? ["True", "False"] : undefined);

  function submitAnswer() {
    if (!question || !answerPresent || !userId || feedback || submitted.current) return;
    submitted.current = true;
    try {
      const checked = validateAnswer(question, answer);
      if (!checked || typeof checked.correct !== "boolean") throw new Error("Invalid answer validation result");
      setFeedback({ correct: checked.correct, explanation: question.explanation, answer: String(question.correctAnswer) });
    } catch {
      setQuestion(null);
      setFeedback(null);
      setUnavailableReason("validation_failure");
    }
  }

  function continueToExit() {
    if (!feedback?.correct || exitContinuationSubmitted.current) return;
    exitContinuationSubmitted.current = true;
    onCorrect();
  }

  return (
    <Modal testID="focus-shield-modal" visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView testID="focus-shield-root" style={[styles.container, { backgroundColor: colors.background }]} edges={["top", "bottom"]}>
        <View testID="focus-shield-topbar" style={[styles.topbar, compactHeader && styles.topbarCompact]}>
          <Text testID="focus-shield-brand" numberOfLines={1} ellipsizeMode="tail" style={[styles.brand, { color: colors.accentText }, compactHeader && styles.brandCompact]}>MOMENTUM · FOCUS SHIELD</Text>
          <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Return to Focus" style={[styles.closeButton, compactHeader && styles.closeButtonCompact]}>
            <Text numberOfLines={compactHeader ? undefined : 1} style={[styles.closeText, { color: colors.secondaryText }]}>Return to Focus</Text>
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.title, { color: colors.primaryText }]}>Before you leave</Text>
          <Text style={[styles.body, { color: colors.secondaryText }]}>Take a moment to answer one question about your current study task. Your Focus timer is paused.</Text>
          <View style={[styles.contextCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.contextTitle, { color: colors.primaryText }]} numberOfLines={2}>{taskTitle || item?.title || "Current Focus task"}</Text>
            <Text style={[styles.meta, { color: colors.mutedText }]}>{courseName || "Study task"}{topic ? ` · ${topic.label}` : ""}</Text>
          </View>

          {(isLoading && !question && !unavailableReason) ? <View style={styles.loading}><ActivityIndicator color={colors.accent} /><Text style={[styles.meta, { color: colors.mutedText }]}>Matching a question to this task…</Text></View> : null}
          {error ? <Text style={[styles.notice, { color: colors.warning }]}>Task details could not be retrieved. The challenge will use only the session details already available; retry or leave without completing.</Text> : null}

          {question && !feedback ? (
            <View style={[styles.questionCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[styles.meta, { color: colors.accentText }]}>{topic?.label} · {question.skill.replaceAll("-", " ")}</Text>
              <Text accessibilityRole="header" style={[styles.question, { color: colors.primaryText }]}>{question.prompt}</Text>
              {choices?.map((choice) => {
                const selected = Array.isArray(answer) ? answer.includes(choice) : answer === choice;
                return <TouchableOpacity key={choice} accessibilityRole={question.answerType === "multiple-choice" ? "checkbox" : "radio"} accessibilityState={{ checked: selected }} onPress={() => setAnswer(question.answerType === "multiple-choice" ? (Array.isArray(answer) ? answer.includes(choice) ? answer.filter((entry) => entry !== choice) : [...answer, choice] : [choice]) : choice)} style={[styles.choice, { borderColor: selected ? colors.accent : colors.border, backgroundColor: selected ? colors.accentSoft : colors.surface }]}><Text style={[styles.choiceText, { color: colors.primaryText }]}>{choice}</Text></TouchableOpacity>;
              })}
              {!choices ? <TextInput value={Array.isArray(answer) ? answer.join(", ") : answer} onChangeText={setAnswer} placeholder="Type your answer" placeholderTextColor={colors.placeholder} accessibilityLabel="Your answer" style={[styles.answerInput, { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.primaryText }]} /> : null}
              {hintVisible && question.hint ? <Text style={[styles.hint, { color: colors.secondaryText }]}>{question.hint}</Text> : null}
              {question.hint && !hintVisible ? <TouchableOpacity accessibilityRole="button" onPress={() => setHintVisible(true)} style={styles.linkButton}><Text style={[styles.link, { color: colors.accentText }]}>Show a hint</Text></TouchableOpacity> : null}
              <ActionButton label="Check answer" disabled={!answerPresent} onPress={submitAnswer} colors={colors} />
            </View>
          ) : null}

          {feedback ? (
            <View style={[styles.feedback, { backgroundColor: feedback.correct ? colors.accentSoft : colors.pressed, borderColor: colors.border }]}>
              <Text style={[styles.contextTitle, { color: feedback.correct ? colors.success : colors.primaryText }]}>{feedback.correct ? "That’s right" : "Good effort"}</Text>
              {!feedback.correct ? <Text style={[styles.body, { color: colors.secondaryText }]}>The answer is {feedback.answer}. You can try another question or return to your session.</Text> : null}
              <Text style={[styles.body, { color: colors.secondaryText }]}>{feedback.explanation}</Text>
              {feedback.correct ? <ActionButton label="Continue to exit" onPress={continueToExit} colors={colors} /> : <ActionButton label="Try another question" onPress={() => nextQuestion()} colors={colors} />}
            </View>
          ) : null}

          {unavailableReason ? (
            <View style={[styles.fallback, { backgroundColor: colors.pressed, borderColor: colors.border }]}>
              <Text style={[styles.contextTitle, { color: colors.primaryText }]}>Verification unavailable</Text>
              <Text style={[styles.body, { color: colors.secondaryText }]}>{UNAVAILABLE_COPY[unavailableReason]}</Text>
              <ActionButton label="Leave Focus without completing" onPress={onLeaveIncomplete} colors={colors} />
            </View>
          ) : null}

          <TouchableOpacity accessibilityRole="button" onPress={onEmergencyExit} style={styles.emergencyButton}>
            <Text style={[styles.emergencyText, { color: colors.warning }]}>Emergency exit</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

function ActionButton({ label, disabled, onPress, colors }: { label: string; disabled?: boolean; onPress: () => void; colors: ReturnType<typeof useTheme>["colors"] }) {
  return <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={onPress} style={[styles.actionButton, { backgroundColor: colors.accent, opacity: disabled ? 0.5 : 1 }]}><Text style={[styles.actionText, { color: colors.accentForeground }]}>{label}</Text></TouchableOpacity>;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topbar: { minHeight: 56, paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  topbarCompact: { flexDirection: "column", alignItems: "flex-start", gap: 4, paddingTop: 6, paddingBottom: 4 },
  brand: { flex: 1, minWidth: 0, fontSize: 12, fontWeight: "700", letterSpacing: 0.6 },
  brandCompact: { width: "100%", flex: 0 },
  closeButton: { flexShrink: 0, minHeight: 48, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 8 },
  closeButtonCompact: { alignSelf: "flex-start" },
  closeText: { fontSize: 14, fontWeight: "600" },
  content: { flexGrow: 1, paddingHorizontal: 22, paddingTop: 20, paddingBottom: 28, gap: 14 },
  title: { fontSize: 25, lineHeight: 32, fontWeight: "700" },
  body: { fontSize: 15, lineHeight: 22 },
  contextCard: { borderWidth: 1, borderRadius: 14, padding: 15, gap: 6 },
  contextTitle: { fontSize: 17, lineHeight: 23, fontWeight: "700" },
  meta: { fontSize: 13, lineHeight: 19 },
  loading: { minHeight: 100, justifyContent: "center", alignItems: "center", gap: 10 },
  notice: { fontSize: 14, lineHeight: 20 },
  questionCard: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  question: { fontSize: 19, lineHeight: 27, fontWeight: "600" },
  choice: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, justifyContent: "center" },
  choiceText: { fontSize: 16, lineHeight: 22 },
  answerInput: { minHeight: 50, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontSize: 16 },
  hint: { fontSize: 14, lineHeight: 20 },
  linkButton: { alignSelf: "flex-start", paddingVertical: 6 },
  link: { fontSize: 14, fontWeight: "600" },
  actionButton: { minHeight: 52, alignItems: "center", justifyContent: "center", borderRadius: 13, paddingHorizontal: 16, marginTop: 3 },
  actionText: { fontSize: 16, fontWeight: "700" },
  feedback: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  fallback: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 9 },
  emergencyButton: { minHeight: 48, alignItems: "center", justifyContent: "center", marginTop: 4 },
  emergencyText: { fontSize: 14, fontWeight: "700" },
});
