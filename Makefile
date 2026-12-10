# Agent runner shortcuts (see ops/agents/README.md)
.PHONY: agents-start agents-stop agents-resume agents-status agents-logs agents-kill
agents-start:  ; @ops/agents/agents.sh start
agents-stop:   ; @ops/agents/agents.sh stop
agents-resume: ; @ops/agents/agents.sh resume
agents-status: ; @ops/agents/agents.sh status
agents-logs:   ; @ops/agents/agents.sh logs
agents-kill:   ; @ops/agents/agents.sh kill
