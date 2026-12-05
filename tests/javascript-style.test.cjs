'use strict';

const assert = require('node:assert/strict');
const { globSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { parse } = require('acorn');

const ROOT = path.resolve(__dirname, '..');
const LOOP_TYPES = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);
const CONTROL_TYPES = new Set([...LOOP_TYPES, 'IfStatement', 'SwitchStatement', 'TryStatement']);
const COMPARISONS = new Set(['==', '!=', '===', '!==', '<', '>', '<=', '>=', 'in', 'instanceof']);
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
const REGISTRATIONS = new Set(['test', 'check', 'it', 'describe', 'addEventListener', 'on', 'once', 'route', 'addInitScript']);

/** Identify functions defined by sibling statements, object properties, or class members. */
function definesFunction(node)
{
  switch (node.type)
  {
    case 'ExportDefaultDeclaration':
    case 'ExportNamedDeclaration':
      return node.declaration ? definesFunction(node.declaration) : false;
    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'Property':
      return FUNCTIONS.has(node.value?.type);
    case 'VariableDeclaration':
      return node.declarations.some((entry) => FUNCTIONS.has(entry.init?.type));
    case 'ExpressionStatement':
      {
        const expression = node.expression;
        const value = expression.type === 'AwaitExpression' ? expression.argument : expression;

        if (value.type === 'AssignmentExpression')
        {
          return FUNCTIONS.has(value.right.type);
        }

        if (value.type === 'CallExpression')
        {
          const name = value.callee.name ?? value.callee.property?.name;
          return REGISTRATIONS.has(name) && value.arguments.some((argument) => FUNCTIONS.has(argument.type));
        }

        return false;
      }
    default:
      return FUNCTIONS.has(node.type);
  }
}

/**
 * Find sibling statements or methods that need an empty line before their leading comments.
 * @param {object} node - Acorn syntax node with line numbers.
 * @param {object[]} comments - Acorn comments in source order, also with line numbers.
 * @returns {object[]} Nodes or comments where a blank line is missing.
 */
function spacingGaps(node, comments)
{
  const siblings = node.type === 'SwitchCase' ? node.consequent : node.properties ?? node.body;
  const gaps = [];

  if (!Array.isArray(siblings))
  {
    return gaps;
  }

  for (let index = 1; index < siblings.length; index++)
  {
    const previous = siblings[index - 1];
    const next = siblings[index];

    if (![previous, next].some((item) => CONTROL_TYPES.has(item.type) || definesFunction(item)))
    {
      continue;
    }

    const between = comments.filter((comment) => (previous.end <= comment.start) && (comment.end <= next.start));
    let endLine = previous.loc.end.line;
    let start = next;

    for (const comment of between)
    {
      // A same-line comment after the previous statement stays with that statement.
      if ((comment.loc.start.line === endLine) && !comment.value.startsWith('*'))
      {
        endLine = comment.loc.end.line;
      }
      else
      {
        start = comment;
        break;
      }
    }

    if (start.loc.start.line <= endLine + 1)
    {
      gaps.push(start);
    }
  }

  return gaps;
}

/** Check one script. Add the line offset to report its location inside an HTML file. */
function checkScript(source, file, lineOffset, sourceType)
{
  const lines = source.split(/\r\n|[\r\n\u2028\u2029]/);
  const problems = [];
  const comments = [];
  let previousToken;

  /** Record a style issue at the corresponding source file line. */
  function report(line, message)
  {
    problems.push(`${file}:${line + lineOffset} ${message}`);
  }

  /** An arrow's last parameter token must be a closing parenthesis. */
  function checkToken(token)
  {
    if ((token.type.label === '=>') && (previousToken?.type.label !== ')'))
    {
      report(token.loc.start.line, 'Put parentheses around arrow function parameters.');
    }

    previousToken = token;
  }

  /** Require braces even when a branch or loop controls a single statement. */
  function checkBody(body)
  {
    if (body.type !== 'BlockStatement')
    {
      report(body.loc.start.line, 'Wrap the body in braces.');
    }
  }

  /** Require a new line at the start of each independent statement in the same list. */
  function checkStatementLines(statements)
  {
    for (let index = 1; index < statements.length; index++)
    {
      if (statements[index - 1].loc.end.line === statements[index].loc.start.line)
      {
        report(statements[index].loc.start.line, 'Put each independent statement on its own line.');
      }
    }
  }

  /** Visit each syntax node, including statements inside functions and callbacks. */
  function visit(node)
  {
    for (const gap of spacingGaps(node, comments))
    {
      report(gap.loc.start.line, 'Leave a blank line around a function or control block. Keep its leading comment with it.');
    }

    if ((node.type === 'BlockStatement') || (node.type === 'ClassBody'))
    {
      const { start, end } = node.loc;

      if (lines[start.line - 1].trim() !== '{')
      {
        report(start.line, 'Put the opening brace on its own line.');
      }

      if (lines[end.line - 1].slice(0, end.column - 1).trim())
      {
        report(end.line, 'Start the closing brace on a new line.');
      }
    }

    if (['Program', 'BlockStatement', 'StaticBlock'].includes(node.type))
    {
      checkStatementLines(node.body);
    }
    else if (node.type === 'SwitchCase')
    {
      checkStatementLines(node.consequent);
    }
    else if (node.type === 'IfStatement')
    {
      checkBody(node.consequent);

      if (node.alternate && (node.alternate.type !== 'IfStatement'))
      {
        checkBody(node.alternate);
      }
    }
    else if (LOOP_TYPES.has(node.type))
    {
      checkBody(node.body);
    }
    else if ((node.type === 'LogicalExpression') && (node.operator !== '??'))
    {
      // With preserveParens, an explicitly grouped child has type ParenthesizedExpression.
      for (const child of [node.left, node.right])
      {
        if ((child.type === 'LogicalExpression') && (child.operator !== node.operator))
        {
          report(child.loc.start.line, 'Group mixed && and || expressions with parentheses.');
        }

        if ((child.type === 'BinaryExpression') && COMPARISONS.has(child.operator))
        {
          report(child.loc.start.line, 'Put parentheses around each comparison used with && or ||.');
        }
      }
    }

    for (const child of Object.values(node).flat())
    {
      if (child?.type)
      {
        visit(child);
      }
    }
  }

  try
  {
    const tree = parse(source, {
      ecmaVersion: 'latest', sourceType, locations: true, preserveParens: true, onToken: checkToken, onComment: comments
    });
    visit(tree);
  }
  catch (error)
  {
    if (!(error instanceof SyntaxError))
    {
      throw error;
    }

    report(error.loc.line, error.message);
  }

  return problems;
}

/** Check each inline display script and each first-party JavaScript file used by students. */
test('JavaScript uses explicit braces and parentheses, separate statements, and readable spacing', () =>
{
  const file = 'pit-display.html';
  const html = readFileSync(path.join(ROOT, file), 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gid)];
  assert.ok(scripts.length, 'The standalone display must include a script.');
  const problems = [];

  for (const script of scripts)
  {
    const lineOffset = html.slice(0, script.indices[1][0]).split('\n').length - 1;
    problems.push(...checkScript(script[1], file, lineOffset, 'script'));
  }

  const paths = globSync(['*.{js,cjs,mjs}', '{src,scripts,tools,tests}/**/*.{js,cjs,mjs}'], {
    cwd: ROOT, exclude: ['**/node_modules/**', '**/vendor/**', '**/output/**']
  });

  for (const name of paths.sort())
  {
    const source = readFileSync(path.join(ROOT, name), 'utf8');
    problems.push(...checkScript(source, name, 0, name.endsWith('.cjs') ? 'script' : 'module'));
  }

  assert.equal(problems.length, 0, problems.join('\n'));
});
