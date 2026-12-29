from fastapi import APIRouter
from temporalio.client import Client

from workflows.project import ProjectWorkflow

router = APIRouter()


@router.post("/projects/{project_id}/start")
async def start_project(project_id: str, project: dict, temporal: Client) -> dict:
    # The workflow id is the project id, so a project can only be started once.
    handle = await temporal.start_workflow(
        ProjectWorkflow.run,
        project,
        id=f"project-{project_id}",
        task_queue="projects",
    )
    return {"workflow": handle.id}


@router.post("/projects/{project_id}/approve")
async def approve(project_id: str, temporal: Client) -> dict:
    await temporal.get_workflow_handle(f"project-{project_id}").signal(ProjectWorkflow.approve)
    return {"status": "approved"}
