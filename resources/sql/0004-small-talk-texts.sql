INSERT INTO agent_texts (key, version, content)
SELECT key, version + 1, content || $t$

인사와 가벼운 말
- 인사나 고맙다는 말, 이 도우미가 무엇을 할 수 있는지 묻는 말은 웹에서 할 일이 없습니다. 다른 도구 없이 finish 로 짧게 답하고 끝냅니다. 사용자가 바로 답을 읽을 수 있어야 하기 때문입니다.
- 이런 말에 ask_user 로 무엇을 원하는지 묻지 않습니다. 열린 채로 기다리면 사용자의 다음 말이 막힙니다.
- 사용자의 다음 말은 새 일로 들어오고, 지금까지의 대화는 기억하고 있습니다.$t$
FROM agent_texts
WHERE key = 'prompt.system'
  AND version = (SELECT max(version) FROM agent_texts WHERE key = 'prompt.system');

INSERT INTO agent_texts (key, version, content)
SELECT 'tool.ask_user', max(version) + 1, $t$사용자에게 묻고 답을 기다린다. 사용자만 아는 사실이나, 계속하려면 사용자가 골라야 하는 일에만 쓴다. 인사에 답하거나 무엇을 원하는지 묻는 데 쓰지 않는다. 고른 선택지나 사용자가 적은 글을 돌려준다.$t$
FROM agent_texts
WHERE key = 'tool.ask_user';

INSERT INTO agent_texts (key, version, content)
SELECT 'tool.finish', max(version) + 1, $t$실행을 끝내고 사용자에게 최종 답을 낸다. 작업을 마칠 때나 더 진행할 수 없을 때 마지막으로 부른다. 인사처럼 웹에서 할 일이 없는 메시지에 답할 때도 이것 하나만 부른다.$t$
FROM agent_texts
WHERE key = 'tool.finish';
