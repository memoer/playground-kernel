INSERT INTO agent_texts (key, version, content)
VALUES
  ('action.press_at', 1, $t$'{element}' 부분을 누르려고 해요.$t$),
  ('action.press_at_type', 1, $t$'{element}' 부분을 누르고 '{text}'라고 입력하려고 해요.$t$),
  ('action.drag_element', 1, $t$'{element}' 부분을 끌어다 놓으려고 해요.$t$),
  ('element.described', 1, $t${target}(화면에서 보이는 모습)$t$);

INSERT INTO agent_texts (key, version, content)
SELECT 'prompt.level.ask_before_changes', max(version) + 1, $t$사이트의 데이터를 바꾸는 동작(effect 가 change)과, 이름이나 주소에 삭제나 결제처럼 바꾸는 말이 있는 버튼은 코드가 사용자에게 먼저 묻습니다. 거절하면 USER_REJECTED 가 옵니다. 그 밖의 버튼은 ref 로 누르든 화면 좌표로 누르든 묻지 않고 누르고, 사이트가 띄우는 확인 창도 묻지 않고 수락합니다. 그래서 "확인"처럼 이름에 드러나지 않아도 누르면 데이터가 바뀌는 버튼은 effect 를 change 로 적습니다. read 로 적은 동작에 질문이 와도 정상이며 피해 가지 않습니다.$t$
FROM agent_texts
WHERE key = 'prompt.level.ask_before_changes';
