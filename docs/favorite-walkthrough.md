# Use a favorite in a project

Open a local folder in desktop VS Code and select **PluginSkills** in the Activity Bar. This walkthrough uses an empty project called `demo-project` and the default project target, `.agents/skills/`.

## 1. File one favorite in two folders

In **My Library**, use **New Folder** twice to create **Writing** and **Review**. On the **Writing** row, choose **Add Skill**. Add a local skill folder with a valid `SKILL.md`, or choose **Create Locally** and fill in the draft's description and instructions. The example uses **Release Notes** as the favorite title and `release-notes` as the skill name.

Right-click **Release Notes** in **Writing**, choose **Also Add to…**, then select **Review**. Expand both folders to see the same favorite in each.

![My Library shows Release Notes under both Review and Writing. In This Project is empty.](images/favorite-two-folders.png)

## 2. Install it in the project

On either **Release Notes** row, choose **Install** (the cloud download icon). Review the destination, then confirm **Install**. The copy at `.agents/skills/release-notes/` appears in **In This Project**, and both library rows show that the skill is installed.

![Both Release Notes entries say Installed, and In This Project lists a single Release Notes copy.](images/favorite-installed.png)

## 3. Remove the project copy

In **In This Project**, select **Remove from Project** (the minus icon) on the installed row. The project list becomes empty and **Release Notes** is available to install again from either library folder.

![In This Project is empty again. Release Notes remains available in both Review and Writing.](images/favorite-preserved.png)
